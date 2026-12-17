import importlib
import json
from datetime import UTC, datetime

import boto3
import pytest
import requests
from botocore.exceptions import ClientError
from moto import mock_aws

BUCKET = "media-test"
TABLE = "catalog-test"
ADMIN = {"token_use": "id", "email": "admin@example.com", "email_verified": "true"}
ONE = "11111111-1111-1111-1111-111111111111"
TWO = "22222222-2222-2222-2222-222222222222"


@pytest.fixture
def aws(monkeypatch):
    for name, value in {
        "AWS_ACCESS_KEY_ID": "testing",
        "AWS_SECRET_ACCESS_KEY": "testing",
        "AWS_DEFAULT_REGION": "us-east-1",
        "BUCKET": BUCKET,
        "KEY_ROOT": "dev/",
        "MEDIA_DOMAIN": "cdn.example.com",
        "ADMIN_EMAILS": " Admin@Example.com , other@example.com",
        "CATALOG_TABLE": TABLE,
        "DISTRIBUTION_ID": "",
        "INVALIDATION_PATH": "/prod/index",
    }.items():
        monkeypatch.setenv(name, value)

    with mock_aws():
        s3 = boto3.client("s3", region_name="us-east-1")
        s3.create_bucket(Bucket=BUCKET)
        dynamodb = boto3.resource("dynamodb", region_name="us-east-1")
        table = dynamodb.create_table(
            TableName=TABLE,
            KeySchema=[{"AttributeName": "id", "KeyType": "HASH"}],
            AttributeDefinitions=[{"AttributeName": "id", "AttributeType": "S"}],
            BillingMode="PAY_PER_REQUEST",
        )
        songs = []
        for song_id, title in [(ONE, "One"), (TWO, "Two")]:
            song = {
                "id": song_id,
                "title": title,
                "audioKey": f"dev/songs/{title}/audio_file.mp3",
                "imageKey": f"dev/songs/{title}/image_file.jpg",
            }
            for key in (song["audioKey"], song["imageKey"]):
                s3.put_object(Bucket=BUCKET, Key=key, Body=b"old")
            songs.append(song)
        table.put_item(Item={"id": "catalog", "version": 1, "songs": songs})

        import admin

        yield {"admin": importlib.reload(admin), "s3": s3, "table": table}


@pytest.fixture
def admin(aws):
    return aws["admin"]


def call(admin, route, body=None, claims=ADMIN):
    event = {
        "routeKey": route,
        "requestContext": {"authorizer": {"jwt": {"claims": claims}}},
    }
    if body is not None:
        event["body"] = json.dumps(body)
    response = admin.handler(event, None)
    return response["statusCode"], json.loads(response["body"])


def upload(admin, kind, content_type, body=b"new"):
    status, result = call(
        admin,
        "POST /uploads",
        {"kind": kind, "contentType": content_type, "size": len(body)},
    )
    assert status == 200
    response = requests.put(
        result["url"], data=body, headers={"Content-Type": content_type}
    )
    response.raise_for_status()
    return result["uploadId"]


def keys(s3):
    listing = s3.list_objects_v2(Bucket=BUCKET)
    return sorted(item["Key"] for item in listing.get("Contents", []))


def saved_catalog(aws):
    item = aws["table"].get_item(Key={"id": "catalog"})["Item"]
    return int(item["version"]), item["songs"]


def existing(*titles_and_ids):
    return [{"id": song_id, "title": title} for title, song_id in titles_and_ids]


@pytest.mark.parametrize(
    "claims",
    [
        {},
        {**ADMIN, "email": "someone@example.com"},
        {**ADMIN, "email_verified": "false"},
        {**ADMIN, "token_use": "access"},
    ],
)
def test_refuses_anyone_who_isnt_an_admin(admin, claims):
    assert call(admin, "GET /catalog", claims=claims) == (
        403,
        {"message": "This account can't manage songs"},
    )


def test_returns_the_catalog(admin):
    status, body = call(admin, "GET /catalog")

    assert status == 200
    base = "https://cdn.example.com/dev/songs"
    assert body == {
        "version": 1,
        "songs": [
            {
                "id": ONE,
                "title": "One",
                "audioUrl": f"{base}/One/audio_file.mp3",
                "imageUrl": f"{base}/One/image_file.jpg",
            },
            {
                "id": TWO,
                "title": "Two",
                "audioUrl": f"{base}/Two/audio_file.mp3",
                "imageUrl": f"{base}/Two/image_file.jpg",
            },
        ],
    }


def test_fails_when_there_is_no_catalog(aws, admin):
    aws["table"].delete_item(Key={"id": "catalog"})

    status, body = call(admin, "GET /catalog")

    assert status == 500
    assert "Import it first" in body["message"]


def test_rejects_unknown_routes_and_bad_json(admin):
    assert call(admin, "DELETE /catalog")[0] == 404
    event = {
        "routeKey": "PUT /catalog",
        "body": "{nope",
        "requestContext": {"authorizer": {"jwt": {"claims": ADMIN}}},
    }
    assert admin.handler(event, None)["statusCode"] == 400


def test_gives_a_signed_upload_url(admin):
    status, body = call(
        admin,
        "POST /uploads",
        {"kind": "image", "contentType": "image/png", "size": 1000},
    )

    assert status == 200
    assert len(body["uploadId"]) == 32
    assert f"/dev/uploads/image/{body['uploadId']}?" in body["url"]
    assert "content-type" in body["url"]  # Signed, so the browser must match it


@pytest.mark.parametrize(
    "request_body",
    [
        None,
        {"kind": "video", "contentType": "video/mp4", "size": 1},
        {"kind": "audio", "contentType": "image/png", "size": 1},
        {"kind": "audio", "contentType": "audio/mpeg", "size": 0},
        {"kind": "audio", "contentType": "audio/mpeg", "size": True},
        {"kind": "image", "contentType": "image/png", "size": 10 * 1024 * 1024 + 1},
    ],
)
def test_refuses_uploads_that_break_the_rules(admin, request_body):
    assert call(admin, "POST /uploads", request_body)[0] == 400


def test_saves_a_new_song(aws, admin):
    audio = upload(admin, "audio", "audio/mp3")
    image = upload(admin, "image", "image/png")

    status, body = call(
        admin,
        "PUT /catalog",
        {
            "version": 1,
            "songs": [
                {"title": " Three ", "audioUploadId": audio, "imageUploadId": image},
                *existing(("One", ONE), ("Two", TWO)),
            ],
        },
    )

    assert status == 200
    assert body["version"] == 2
    assert "notice" not in body
    new = body["songs"][0]
    assert new["title"] == "Three"
    assert [song["title"] for song in body["songs"]] == ["Three", "One", "Two"]
    audio_key = f"dev/songs/{new['id']}/audio-{audio}.mp3"
    image_key = f"dev/songs/{new['id']}/image-{image}.png"
    assert new["audioUrl"] == f"https://cdn.example.com/{audio_key}"
    assert new["imageUrl"] == f"https://cdn.example.com/{image_key}"

    head = aws["s3"].head_object(Bucket=BUCKET, Key=audio_key)
    assert head["ContentType"] == "audio/mpeg"
    assert head["CacheControl"] == "public, max-age=31536000, immutable"
    assert not [key for key in keys(aws["s3"]) if "/uploads/" in key]

    version, songs = saved_catalog(aws)
    assert version == 2
    assert songs[0] == {
        "id": new["id"],
        "title": "Three",
        "audioKey": audio_key,
        "imageKey": image_key,
    }


def test_replacing_a_file_moves_the_old_one_to_the_trash(aws, admin):
    audio = upload(admin, "audio", "audio/mpeg")

    status, body = call(
        admin,
        "PUT /catalog",
        {
            "version": 1,
            "songs": [
                {"id": ONE, "title": "One", "audioUploadId": audio},
                *existing(("Two", TWO)),
            ],
        },
    )

    assert status == 200
    assert body["songs"][0]["audioUrl"].endswith(f"/dev/songs/{ONE}/audio-{audio}.mp3")
    assert body["songs"][0]["imageUrl"].endswith("/dev/songs/One/image_file.jpg")
    today = f"{datetime.now(UTC):%Y-%m-%d}"
    assert keys(aws["s3"]) == sorted(
        [
            f"dev/songs/{ONE}/audio-{audio}.mp3",
            "dev/songs/One/image_file.jpg",
            "dev/songs/Two/audio_file.mp3",
            "dev/songs/Two/image_file.jpg",
            f"dev/trash/{today}/songs/One/audio_file.mp3",
        ]
    )


def test_deleting_a_song_moves_its_files_to_the_trash(aws, admin):
    status, body = call(
        admin, "PUT /catalog", {"version": 1, "songs": existing(("Two", TWO))}
    )

    assert status == 200
    assert [song["title"] for song in body["songs"]] == ["Two"]
    today = f"{datetime.now(UTC):%Y-%m-%d}"
    assert keys(aws["s3"]) == [
        "dev/songs/Two/audio_file.mp3",
        "dev/songs/Two/image_file.jpg",
        f"dev/trash/{today}/songs/One/audio_file.mp3",
        f"dev/trash/{today}/songs/One/image_file.jpg",
    ]


def test_renaming_and_reordering_leave_the_files_alone(aws, admin):
    before = keys(aws["s3"])

    status, body = call(
        admin,
        "PUT /catalog",
        {"version": 1, "songs": existing(("Second", TWO), ("First", ONE))},
    )

    assert status == 200
    assert [song["title"] for song in body["songs"]] == ["Second", "First"]
    assert keys(aws["s3"]) == before


def test_refuses_a_save_based_on_an_old_version(aws, admin):
    status, _ = call(
        admin, "PUT /catalog", {"version": 0, "songs": existing(("One", ONE))}
    )

    assert status == 409
    assert saved_catalog(aws)[0] == 1


def test_a_save_that_loses_a_race_removes_its_copies(aws, admin, monkeypatch):
    audio = upload(admin, "audio", "audio/mpeg")
    image = upload(admin, "image", "image/jpeg")
    before = keys(aws["s3"])
    # Someone else saves between this save reading the catalog and writing it.
    stale = admin.load_catalog()
    aws["table"].update_item(
        Key={"id": "catalog"},
        UpdateExpression="SET version = :two",
        ExpressionAttributeValues={":two": 2},
    )
    monkeypatch.setattr(admin, "load_catalog", lambda: stale)

    status, _ = call(
        admin,
        "PUT /catalog",
        {
            "version": 1,
            "songs": [
                {"title": "Three", "audioUploadId": audio, "imageUploadId": image}
            ],
        },
    )

    assert status == 409
    assert keys(aws["s3"]) == before


@pytest.mark.parametrize(
    "songs",
    [
        [],
        [{"id": "unknown", "title": "One"}],
        [{"id": ONE, "title": "One"}, {"id": ONE, "title": "One again"}],
        [{"id": ONE, "title": "   "}],
        [{"id": ONE, "title": "x" * 101}],
        [{"id": ONE, "title": "One", "audioUploadId": "../../songs/Two"}],
        [{"id": ONE, "title": "One", "audioUploadId": "a" * 32}],  # Not uploaded
        [{"title": "New", "audioUploadId": "a" * 32}],  # No image
        ["One"],
    ],
)
def test_refuses_invalid_saves(aws, admin, songs):
    before = keys(aws["s3"])

    status, _ = call(admin, "PUT /catalog", {"version": 1, "songs": songs})

    assert status == 400
    assert saved_catalog(aws)[0] == 1
    assert keys(aws["s3"]) == before


def test_checks_uploads_the_url_couldnt_limit(aws, admin, monkeypatch):
    monkeypatch.setitem(admin.FILE_RULES["image"], "max_size", 3)
    too_big = upload(admin, "image", "image/png", b"123")
    aws["s3"].put_object(
        Bucket=BUCKET, Key=f"dev/uploads/image/{too_big}", Body=b"1234"
    )
    wrong_type = upload(admin, "audio", "audio/mpeg")
    aws["s3"].put_object(
        Bucket=BUCKET,
        Key=f"dev/uploads/audio/{wrong_type}",
        Body=b"new",
        ContentType="text/html",
    )

    for song in [
        {"id": ONE, "title": "One", "imageUploadId": too_big},
        {"id": ONE, "title": "One", "audioUploadId": wrong_type},
    ]:
        status, _ = call(admin, "PUT /catalog", {"version": 1, "songs": [song]})
        assert status == 400


class FakeCloudFront:
    def __init__(self, fail=False):
        self.fail = fail
        self.invalidations = []

    def create_invalidation(self, **kwargs):
        if self.fail:
            raise ClientError({"Error": {"Code": "AccessDenied"}}, "CreateInvalidation")
        self.invalidations.append(kwargs)


def test_a_save_clears_the_players_cache(admin, monkeypatch):
    monkeypatch.setattr(admin, "DISTRIBUTION_ID", "E123")
    monkeypatch.setattr(admin, "cloudfront", FakeCloudFront())

    status, body = call(
        admin, "PUT /catalog", {"version": 1, "songs": existing(("One", ONE))}
    )

    assert status == 200
    assert "notice" not in body
    [invalidation] = admin.cloudfront.invalidations
    assert invalidation["DistributionId"] == "E123"
    assert invalidation["InvalidationBatch"]["Paths"] == {
        "Quantity": 1,
        "Items": ["/prod/index"],
    }


def test_says_so_when_the_players_cache_cant_be_cleared(aws, admin, monkeypatch):
    monkeypatch.setattr(admin, "DISTRIBUTION_ID", "E123")
    monkeypatch.setattr(admin, "cloudfront", FakeCloudFront(fail=True))

    status, body = call(
        admin, "PUT /catalog", {"version": 1, "songs": existing(("One", ONE))}
    )

    assert status == 200
    assert "up to a day" in body["notice"]
    assert saved_catalog(aws)[0] == 2
