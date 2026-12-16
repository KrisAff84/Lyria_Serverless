import json

import pytest
from botocore.stub import Stubber

import lambda_function

CLOUDFRONT_URL = "cdn.example.com"


@pytest.fixture
def dynamodb():
    with Stubber(lambda_function.dynamodb) as stub:
        yield stub
        stub.assert_no_pending_responses()


@pytest.fixture
def s3():
    with Stubber(lambda_function.s3) as stub:
        yield stub
        stub.assert_no_pending_responses()


def stub_song_order(stub, order, table="lyria_song_order_prod"):
    items = [{"song_order": {"S": order}}] if order is not None else []
    stub.add_response("scan", {"Items": items}, {"TableName": table})


def stub_songs(stub, titles, bucket="storage-prod", prefix="songs/"):
    """Mimic the bucket listing: each folder's marker key comes before its files."""
    listing = [prefix]
    for title in titles:
        listing += [
            f"{prefix}{title}/",
            f"{prefix}{title}/audio.mp3",
            f"{prefix}{title}/image.png",
        ]
    stub.add_response(
        "list_objects_v2",
        {"Contents": [{"Key": key} for key in listing]},
        {"Bucket": bucket, "Prefix": prefix},
    )


def test_get_song_order_parses_comma_separated_indexes(dynamodb):
    stub_song_order(dynamodb, "2,0,1")

    order = lambda_function.get_song_order("lyria_song_order_prod", "song_order")

    assert order == [2, 0, 1]


@pytest.mark.parametrize(
    ("stored", "message"),
    [(None, "No items found"), ("1,two", "invalid literal")],
)
def test_get_song_order_rejects_missing_or_malformed_data(dynamodb, stored, message):
    stub_song_order(dynamodb, stored)

    with pytest.raises(RuntimeError, match=message):
        lambda_function.get_song_order("lyria_song_order_prod", "song_order")


def test_get_song_order_wraps_aws_errors(dynamodb):
    dynamodb.add_client_error("scan", "AccessDeniedException")

    with pytest.raises(RuntimeError, match="AccessDeniedException"):
        lambda_function.get_song_order("lyria_song_order_prod", "song_order")


def test_get_song_lists_applies_song_order_and_cleans_titles(s3):
    stub_songs(s3, ["First_Song", "It*s_Second", "Third"])

    response = lambda_function.get_song_lists("storage-prod", [1, 2, 0], CLOUDFRONT_URL)

    assert response["statusCode"] == 200
    assert response["headers"] == {"Content-Type": "application/json"}
    base = f"https://{CLOUDFRONT_URL}/songs"
    assert json.loads(response["body"]) == {
        "song_list": ["It's Second", "Third", "First Song"],
        "audio_urls": [
            f"{base}/It*s_Second/audio.mp3",
            f"{base}/Third/audio.mp3",
            f"{base}/First_Song/audio.mp3",
        ],
        "image_urls": [
            f"{base}/It*s_Second/image.png",
            f"{base}/Third/image.png",
            f"{base}/First_Song/image.png",
        ],
        "current_title": "It's Second",
        "current_audio_url": f"{base}/It*s_Second/audio.mp3",
        "current_image_url": f"{base}/It*s_Second/image.png",
        "bucket_name": "storage-prod",
    }


@pytest.mark.parametrize(
    ("bucket", "table", "prefix"),
    [
        ("storage-dev", "lyria_song_order_dev", "dev/songs/"),
        ("storage-prod", "lyria_song_order_prod", "songs/"),
    ],
)
def test_handler_uses_resources_for_the_stage(dynamodb, s3, bucket, table, prefix):
    stub_song_order(dynamodb, "1,0", table)
    stub_songs(s3, ["One", "Two"], bucket, prefix)

    response = lambda_function.handler({"stageVariables": {"bucket": bucket}}, None)

    body = json.loads(response["body"])
    assert body["song_list"] == ["Two", "One"]
    assert body["bucket_name"] == bucket
    assert f"/{prefix}Two/" in body["current_audio_url"]
