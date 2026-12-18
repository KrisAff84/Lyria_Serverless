"""The admin page's API: reads and saves the song catalog, and takes uploads.

    GET  /catalog  -> {version, songs: [{id, title, audioUrl, imageUrl}]}
    PUT  /catalog  <- {version, songs: [{id?, title, audioUploadId?, imageUploadId?}]}
                   -> the saved catalog, plus a `notice` if something needs
                      saying, or 409 if `version` is out of date
    POST /uploads  <- {kind, contentType, size}
                   -> {uploadId, url}, where `url` accepts a PUT of the file
    GET  /stats    -> {visits, averageListenSeconds, days: [{date, visits, visitors}],
                       songs: [{id, title, deleted, plays, listenSeconds}]}

API Gateway only lets requests through with a valid Cognito ID token. This
checks the email in it again, so taking someone out of ADMIN_EMAILS locks them
out even though their Cognito user still exists.

Uploads go to a temporary folder, and nothing changes for listeners until a
save. A save copies them into place under new keys, so the media CloudFront
never needs invalidating, and moves files that are no longer used to a trash
folder that S3 empties after 30 days.
"""

import json
import logging
import os
import re
import uuid
from base64 import b64decode
from datetime import UTC, datetime, timedelta

import boto3
from boto3.dynamodb.conditions import Key
from botocore.config import Config
from botocore.exceptions import ClientError
from dateutil import tz

logger = logging.getLogger()
logger.setLevel(logging.INFO)

REGION = "us-east-1"
BUCKET = os.environ["BUCKET"]
KEY_ROOT = os.environ.get(
    "KEY_ROOT", ""
)  # "dev/" in dev, which shares the media CloudFront
MEDIA_URL = f"https://{os.environ['MEDIA_DOMAIN']}"
ADMIN_EMAILS = frozenset(
    email.strip().lower()
    for email in os.environ["ADMIN_EMAILS"].split(",")
    if email.strip()
)
DISTRIBUTION_ID = os.environ.get("DISTRIBUTION_ID", "")
INVALIDATION_PATH = os.environ.get("INVALIDATION_PATH", "")

# The same rules as static/lyria/songDialog.js. Values are the file extension.
FILE_RULES = {
    "audio": {
        "types": {"audio/mpeg": "mp3", "audio/mp3": "mp3"},
        "max_size": 50 * 1024 * 1024,
    },
    "image": {
        "types": {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"},
        "max_size": 10 * 1024 * 1024,
    },
}
CONTENT_TYPES = {"audio/mp3": "audio/mpeg"}  # Stored under the standard name
MAX_TITLE_LENGTH = 100  # The same as the title input's maxlength
MAX_SONGS = 500
UPLOAD_URL_LIFETIME = 15 * 60  # Seconds
UPLOAD_ID = re.compile(r"[0-9a-f]{32}")
# Each saved file gets a new key, so browsers and CloudFront can keep it forever.
CACHE_CONTROL = "public, max-age=31536000, immutable"
DAYS_SHOWN = 30
# When a day starts and ends. The same as in src/activity.py.
TIME_ZONE = tz.gettz(os.environ.get("STATS_TIME_ZONE", "UTC"))

dynamodb = boto3.resource("dynamodb", region_name=REGION)
table = dynamodb.Table(os.environ["CATALOG_TABLE"])
stats_table = dynamodb.Table(os.environ["STATS_TABLE"])
s3 = boto3.client("s3", region_name=REGION, config=Config(signature_version="s3v4"))
cloudfront = boto3.client("cloudfront", region_name=REGION)


class HttpError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def handler(event, context):
    try:
        email = signed_in_admin(event)
        route = ROUTES.get(event.get("routeKey"))
        if not route:
            raise HttpError(404, "Not found")
        return respond(200, route(read_body(event), email))
    except HttpError as error:
        return respond(error.status, {"message": error.message})


def signed_in_admin(event):
    claims = (
        event.get("requestContext", {})
        .get("authorizer", {})
        .get("jwt", {})
        .get("claims", {})
    )
    email = str(claims.get("email", "")).lower()
    # API Gateway passes every claim as a string.
    verified = str(claims.get("email_verified", "")).lower() == "true"
    if claims.get("token_use") != "id" or not verified or email not in ADMIN_EMAILS:
        raise HttpError(403, "This account can't manage songs")
    return email


def read_body(event):
    body = event.get("body")
    if not body:
        return None
    if event.get("isBase64Encoded"):
        body = b64decode(body)
    try:
        return json.loads(body)
    except ValueError as error:
        raise HttpError(400, "The request body isn't valid JSON") from error


def respond(status, body):
    return {
        "statusCode": status,
        "headers": {"Content-Type": "application/json", "Cache-Control": "no-store"},
        "body": json.dumps(body),
    }


##########################################################
# GET /catalog
##########################################################


def get_catalog(_body, _email):
    return catalog_response(load_catalog())


def load_catalog():
    item = table.get_item(Key={"id": "catalog"}, ConsistentRead=True).get("Item")
    if not item:
        # Saving would create one, which the import script then refuses to replace.
        raise HttpError(500, f"{table.name} has no catalog. Import it first.")
    return item


def catalog_response(catalog):
    return {
        "version": int(catalog["version"]),
        "songs": [
            {
                "id": song["id"],
                "title": song["title"],
                "audioUrl": f"{MEDIA_URL}/{song['audioKey']}",
                "imageUrl": f"{MEDIA_URL}/{song['imageKey']}",
            }
            for song in catalog["songs"]
        ],
    }


##########################################################
# POST /uploads
##########################################################


def start_upload(body, _email):
    if not isinstance(body, dict):
        raise HttpError(400, "Expected kind, contentType and size")
    kind = body.get("kind")
    content_type = body.get("contentType")
    size = body.get("size")
    rules = FILE_RULES.get(kind) if isinstance(kind, str) else None
    if not rules or content_type not in rules["types"]:
        raise HttpError(400, "That kind of file isn't allowed")
    if type(size) is not int or not 0 < size <= rules["max_size"]:
        raise HttpError(400, "That file is too big")

    upload_id = uuid.uuid4().hex
    url = s3.generate_presigned_url(
        "put_object",
        Params={
            "Bucket": BUCKET,
            "Key": upload_key(kind, upload_id),
            # Signed, so the browser has to send this Content-Type.
            "ContentType": content_type,
        },
        ExpiresIn=UPLOAD_URL_LIFETIME,
    )
    return {"uploadId": upload_id, "url": url}


def upload_key(kind, upload_id):
    return f"{KEY_ROOT}uploads/{kind}/{upload_id}"


##########################################################
# PUT /catalog
##########################################################


def save_catalog(body, email):
    version, requested = parse_save_request(body)
    current = load_catalog()
    if version != int(current["version"]):
        raise HttpError(409, "The songs were changed somewhere else")

    existing = {song["id"]: song for song in current["songs"]}
    songs = []
    copies = []  # (upload key, new key, content type)
    for entry in requested:
        if "id" in entry:
            if entry["id"] not in existing:
                raise HttpError(400, "A song in the request doesn't exist")
            song = dict(existing[entry["id"]])
        else:
            song = {"id": str(uuid.uuid4())}
        song["title"] = entry["title"]

        for kind in FILE_RULES:
            upload_id = entry.get(f"{kind}UploadId")
            if upload_id:
                source = upload_key(kind, upload_id)
                content_type, extension = check_upload(kind, source)
                key = f"{KEY_ROOT}songs/{song['id']}/{kind}-{upload_id}.{extension}"
                copies.append((source, key, content_type))
                song[f"{kind}Key"] = key
            elif f"{kind}Key" not in song:
                raise HttpError(400, f"A new song needs an {kind} file")
        songs.append(song)

    if len({song["id"] for song in songs}) != len(songs):
        raise HttpError(400, "A song is in the request twice")

    for source, key, content_type in copies:
        s3.copy_object(
            Bucket=BUCKET,
            Key=key,
            CopySource={"Bucket": BUCKET, "Key": source},
            ContentType=content_type,
            CacheControl=CACHE_CONTROL,
            MetadataDirective="REPLACE",
        )

    saved = {"id": "catalog", "version": version + 1, "songs": songs}
    try:
        table.put_item(
            Item=saved,
            ConditionExpression="version = :version",
            ExpressionAttributeValues={":version": version},
        )
    except ClientError as error:
        delete_quietly(key for _, key, _ in copies)
        if error.response["Error"]["Code"] == "ConditionalCheckFailedException":
            raise HttpError(409, "The songs were changed somewhere else") from error
        raise

    logger.info(
        "%s saved version %d: %d songs, %d new files",
        email,
        saved["version"],
        len(songs),
        len(copies),
    )
    # The save has happened, so failures from here on are logged, not returned.
    in_use = file_keys(songs)
    move_to_trash(file_keys(current["songs"]) - in_use)
    delete_quietly(source for source, _, _ in copies)
    response = catalog_response(saved)
    if not invalidate_player_cache():
        response["notice"] = (
            "Saved, but the website may show the old songs for up to a day."
        )
    return response


def parse_save_request(body):
    if not isinstance(body, dict):
        raise HttpError(400, "Expected version and songs")
    version = body.get("version")
    songs = body.get("songs")
    if type(version) is not int:
        raise HttpError(400, "Expected a version number")
    if not isinstance(songs, list) or not 0 < len(songs) <= MAX_SONGS:
        raise HttpError(400, f"Expected between 1 and {MAX_SONGS} songs")

    parsed = []
    for song in songs:
        if not isinstance(song, dict):
            raise HttpError(400, "Each song must be an object")
        title = song.get("title")
        title = title.strip() if isinstance(title, str) else ""
        if not 0 < len(title) <= MAX_TITLE_LENGTH:
            raise HttpError(400, f"Titles need 1 to {MAX_TITLE_LENGTH} characters")
        entry = {"title": title}
        if "id" in song:
            if not isinstance(song["id"], str):
                raise HttpError(400, "A song id must be a string")
            entry["id"] = song["id"]
        for kind in FILE_RULES:
            upload_id = song.get(f"{kind}UploadId")
            if upload_id is None:
                continue
            if not isinstance(upload_id, str) or not UPLOAD_ID.fullmatch(upload_id):
                raise HttpError(400, "An upload id isn't valid")
            entry[f"{kind}UploadId"] = upload_id
        parsed.append(entry)
    return version, parsed


def check_upload(kind, key):
    """Checks the uploaded file, as the upload URL can't limit its size."""
    try:
        head = s3.head_object(Bucket=BUCKET, Key=key)
    except ClientError as error:
        # Without s3:ListBucket, which this doesn't need, S3 says 403 for a
        # missing file.
        if error.response["Error"]["Code"] in ("403", "404", "NoSuchKey"):
            raise HttpError(400, f"An {kind} upload wasn't found") from error
        raise
    rules = FILE_RULES[kind]
    content_type = head.get("ContentType")
    if content_type not in rules["types"]:
        raise HttpError(400, f"An {kind} upload isn't an allowed kind of file")
    if head["ContentLength"] > rules["max_size"]:
        raise HttpError(400, f"An {kind} upload is too big")
    return CONTENT_TYPES.get(content_type, content_type), rules["types"][content_type]


def file_keys(songs):
    return {song[key] for song in songs for key in ("audioKey", "imageKey")}


def move_to_trash(keys):
    folder = f"{KEY_ROOT}trash/{datetime.now(UTC):%Y-%m-%d}"
    for key in sorted(keys):
        try:
            s3.copy_object(
                Bucket=BUCKET,
                Key=f"{folder}/{key.removeprefix(KEY_ROOT)}",
                CopySource={"Bucket": BUCKET, "Key": key},
            )
            s3.delete_object(Bucket=BUCKET, Key=key)
        except ClientError:
            logger.exception("Couldn't move %s to the trash", key)


def delete_quietly(keys):
    for key in keys:
        try:
            s3.delete_object(Bucket=BUCKET, Key=key)
        except ClientError:
            logger.exception("Couldn't delete %s", key)


def invalidate_player_cache():
    """Makes the player's CloudFront fetch the new song list. False if it failed."""
    if not DISTRIBUTION_ID:
        return True  # Dev's player calls its API directly
    try:
        cloudfront.create_invalidation(
            DistributionId=DISTRIBUTION_ID,
            InvalidationBatch={
                "Paths": {"Quantity": 1, "Items": [INVALIDATION_PATH]},
                "CallerReference": uuid.uuid4().hex,
            },
        )
    except ClientError:
        logger.exception("Couldn't invalidate %s", INVALIDATION_PATH)
        return False
    return True


##########################################################
# GET /stats
##########################################################


def get_stats(_body, _email):
    """Totals since counting began, and visitors for each of the last 30 days."""
    by_date = {item["id"]: item for item in load_stats("day")}
    visits = sum(count(day, "visits") for day in by_date.values())
    listened = sum(count(day, "listenSeconds") for day in by_date.values())

    today = datetime.now(TIME_ZONE).date()
    dates = [
        (today - timedelta(days=age)).isoformat() for age in reversed(range(DAYS_SHOWN))
    ]
    return {
        "visits": visits,
        "averageListenSeconds": round(listened / visits) if visits else 0,
        "days": [
            {
                "date": date,
                "visits": count(by_date.get(date, {}), "visits"),
                "visitors": count(by_date.get(date, {}), "visitors"),
            }
            for date in dates
        ],
        "songs": song_stats(),
    }


def song_stats():
    """Every song's totals, most played first, including deleted songs' totals."""
    songs = {
        song["id"]: {
            "id": song["id"],
            "title": song["title"],
            "deleted": False,
            "plays": 0,
            "listenSeconds": 0,
        }
        for song in load_catalog()["songs"]
    }
    for item in load_stats("song"):
        _, song_id = item["id"].split("#", 1)
        song = songs.setdefault(
            song_id, {"id": song_id, "deleted": True, "plays": 0, "listenSeconds": 0}
        )
        if song["deleted"]:
            song["title"] = item["title"]  # The last one it had, as days are in order
        song["plays"] += count(item, "plays")
        song["listenSeconds"] += count(item, "listenSeconds")
    return sorted(songs.values(), key=lambda song: -song["plays"])


def load_stats(kind):
    """Every item of one kind, oldest day first."""
    query = {"KeyConditionExpression": Key("kind").eq(kind)}
    while True:
        page = stats_table.query(**query)
        yield from page["Items"]
        if "LastEvaluatedKey" not in page:
            return
        query["ExclusiveStartKey"] = page["LastEvaluatedKey"]


def count(item, name):
    return int(item.get(name, 0))


ROUTES = {
    "GET /catalog": get_catalog,
    "GET /stats": get_stats,
    "PUT /catalog": save_catalog,
    "POST /uploads": start_upload,
}
