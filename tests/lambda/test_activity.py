import importlib
import json
from base64 import b64encode

import boto3
import pytest
from moto import mock_aws

DAY = "2026-12-18"
ANN = "a" * 32
BOB = "b" * 32


@pytest.fixture
def activity(monkeypatch):
    for name, value in {
        "AWS_ACCESS_KEY_ID": "testing",
        "AWS_SECRET_ACCESS_KEY": "testing",
        "AWS_DEFAULT_REGION": "us-east-1",
        "CATALOG_TABLE": "catalog-test",
        "STATS_TABLE": "stats-test",
        "STATS_TIME_ZONE": "America/Chicago",
    }.items():
        monkeypatch.setenv(name, value)

    with mock_aws():
        dynamodb = boto3.resource("dynamodb", region_name="us-east-1")
        catalog = create_table(dynamodb, "catalog-test", "id")
        create_table(dynamodb, "stats-test", "kind", "id")
        songs = [{"id": "one", "title": "One"}, {"id": "two", "title": "Two"}]
        catalog.put_item(Item={"id": "catalog", "songs": songs})

        import activity

        yield importlib.reload(activity)


def create_table(dynamodb, name, *keys):
    return dynamodb.create_table(
        TableName=name,
        KeySchema=[
            {"AttributeName": key, "KeyType": key_type}
            for key, key_type in zip(keys, ("HASH", "RANGE"), strict=False)
        ],
        AttributeDefinitions=[
            {"AttributeName": key, "AttributeType": "S"} for key in keys
        ],
        BillingMode="PAY_PER_REQUEST",
    )


@pytest.fixture(autouse=True)
def fixed_day(activity, monkeypatch):
    class Clock(activity.datetime):
        @classmethod
        def now(cls, zone=None):
            # Already the 19th in UTC
            utc = activity.tz.UTC
            return cls(2026, 12, 19, 3, 0, tzinfo=utc).astimezone(zone)

    monkeypatch.setattr(activity, "datetime", Clock)


def send(activity, **body):
    return activity.handler({"body": json.dumps(body)}, None)["statusCode"]


def stored(activity, kind, item_id):
    item = activity.stats_table.get_item(Key={"kind": kind, "id": item_id}).get("Item")
    return item and {k: v for k, v in item.items() if k not in ("kind", "id")}


def test_counts_every_visit_but_each_visitor_once_a_day(activity):
    for visitor_id in (ANN, ANN, BOB):
        assert send(activity, type="visit", visitorId=visitor_id) == 204

    assert stored(activity, "day", DAY) == {"visits": 3, "visitors": 2}
    assert stored(activity, "visitor", f"{DAY}#{ANN}")["expiresAt"] > 0


def test_adds_up_plays_and_listening_for_each_song(activity):
    send(activity, type="play", songId="one")
    send(activity, type="play", songId="one")
    send(activity, type="listen", songId="one", seconds=40)
    send(activity, type="listen", songId="two", seconds=5)

    assert stored(activity, "song", f"{DAY}#one") == {
        "plays": 2,
        "listenSeconds": 40,
        "title": "One",
    }
    assert stored(activity, "song", f"{DAY}#two") == {
        "listenSeconds": 5,
        "title": "Two",
    }
    assert stored(activity, "day", DAY) == {"listenSeconds": 45}


def test_reads_base64_bodies(activity):
    body = b64encode(json.dumps({"type": "play", "songId": "one"}).encode()).decode()

    response = activity.handler({"body": body, "isBase64Encoded": True}, None)

    assert response == {"statusCode": 204}


@pytest.mark.parametrize(
    "body",
    [
        None,
        "not json",
        "[]",
        '{"type": ["visit"]}',
        '{"type": "other"}',
        '{"type": "visit"}',
        '{"type": "visit", "visitorId": "me"}',
        '{"type": "play", "songId": "unknown"}',
        '{"type": "play", "songId": ["one"]}',
        '{"type": "listen", "songId": "one"}',
        '{"type": "listen", "songId": "one", "seconds": 0}',
        '{"type": "listen", "songId": "one", "seconds": true}',
        '{"type": "listen", "songId": "one", "seconds": 999999}',
        json.dumps({"type": "visit", "visitorId": ANN, "extra": "x" * 1000}),
    ],
)
def test_refuses_anything_else(activity, body):
    assert activity.handler({"body": body}, None) == {"statusCode": 400}
    assert activity.stats_table.scan()["Items"] == []
