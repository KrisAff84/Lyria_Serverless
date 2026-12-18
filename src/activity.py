"""Counts visits and listening on the player, for the admin page's stats.

    POST /activity <- {type: "visit", visitorId}
                   <- {type: "play", songId}             a song passed 30 seconds
                   <- {type: "listen", songId, seconds}  since the last one sent

Anyone can call this, so it only accepts songs that are in the catalog, and API
Gateway limits how often it runs.

It keeps running totals for each day, rather than every event:

    kind       id                      holds
    "day"      "2026-12-18"            visits, visitors, listenSeconds
    "song"     "2026-12-18#songId"     plays, listenSeconds, title
    "visitor"  "2026-12-18#visitorId"  visits, expiresAt

Visitor ids are random, and their items only exist to count each visitor once a
day. DynamoDB deletes them after 90 days.
"""

import json
import os
import re
import time
from base64 import b64decode
from datetime import datetime

import boto3
from dateutil import tz

MAX_BODY_LENGTH = 1000
MAX_LISTEN_SECONDS = 6 * 60 * 60
VISITOR_ID = re.compile(r"[0-9a-f]{32}")
VISITOR_LIFETIME = 90 * 24 * 60 * 60  # Seconds
# When a day starts and ends. The same as in src/admin.py.
TIME_ZONE = tz.gettz(os.environ.get("STATS_TIME_ZONE", "UTC"))

dynamodb = boto3.resource("dynamodb", region_name="us-east-1")
catalog_table = dynamodb.Table(os.environ["CATALOG_TABLE"])
stats_table = dynamodb.Table(os.environ["STATS_TABLE"])


class BadRequest(Exception):
    pass


def handler(event, context):
    try:
        activity = read_activity(event)
        record = RECORDERS.get(activity.get("type"))
        if not record:
            raise BadRequest
        record(activity, f"{datetime.now(TIME_ZONE):%Y-%m-%d}")
    except BadRequest:
        return {"statusCode": 400}
    return {"statusCode": 204}


def read_activity(event):
    body = event.get("body") or ""
    if len(body) > MAX_BODY_LENGTH:
        raise BadRequest
    try:
        if event.get("isBase64Encoded"):
            body = b64decode(body)
        activity = json.loads(body)
    except ValueError as error:
        raise BadRequest from error
    if not isinstance(activity, dict) or not isinstance(activity.get("type"), str):
        raise BadRequest
    return activity


def record_visit(activity, day):
    visitor_id = activity.get("visitorId")
    if not isinstance(visitor_id, str) or not VISITOR_ID.fullmatch(visitor_id):
        raise BadRequest
    visitor = add(
        "visitor",
        f"{day}#{visitor_id}",
        {"visits": 1},
        {"expiresAt": int(time.time()) + VISITOR_LIFETIME},
    )
    is_first_today = visitor["visits"] == 1
    add("day", day, {"visits": 1, "visitors": int(is_first_today)})


def record_play(activity, day):
    song = find_song(activity)
    add("song", f"{day}#{song['id']}", {"plays": 1}, {"title": song["title"]})


def record_listen(activity, day):
    seconds = activity.get("seconds")
    if type(seconds) is not int or not 0 < seconds <= MAX_LISTEN_SECONDS:
        raise BadRequest
    song = find_song(activity)
    add(
        "song",
        f"{day}#{song['id']}",
        {"listenSeconds": seconds},
        {"title": song["title"]},
    )
    add("day", day, {"listenSeconds": seconds})


def find_song(activity):
    catalog = catalog_table.get_item(Key={"id": "catalog"}).get("Item", {})
    for song in catalog.get("songs", []):
        if song["id"] == activity.get("songId"):
            return song
    raise BadRequest


def add(kind, item_id, counts, values=None):
    """Adds to an item's counts, creating it if needed. Returns what changed."""
    values = values or {}
    expression = "ADD " + ", ".join(f"#{name} :{name}" for name in counts)
    if values:
        expression += " SET " + ", ".join(f"#{name} = :{name}" for name in values)
    changes = {**counts, **values}
    return stats_table.update_item(
        Key={"kind": kind, "id": item_id},
        UpdateExpression=expression,
        ExpressionAttributeNames={f"#{name}": name for name in changes},
        ExpressionAttributeValues={f":{name}": changes[name] for name in changes},
        ReturnValues="UPDATED_NEW",
    )["Attributes"]


RECORDERS = {"visit": record_visit, "play": record_play, "listen": record_listen}
