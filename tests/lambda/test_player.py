import json

import pytest
from botocore.stub import Stubber


@pytest.fixture
def player(monkeypatch):
    monkeypatch.setenv("CATALOG_TABLE", "catalog-test")
    monkeypatch.setenv("MEDIA_DOMAIN", "cdn.example.com")
    import player

    with Stubber(player.table.meta.client) as stub:
        player.stub = stub
        yield player
        stub.assert_no_pending_responses()


def stub_catalog(player, response):
    player.stub.add_response(
        "get_item",
        response,
        {"TableName": "catalog-test", "Key": {"id": "catalog"}, "ConsistentRead": True},
    )


def catalog_item(*titles):
    songs = [
        {
            "M": {
                "id": {"S": title},
                "title": {"S": title},
                "audioKey": {"S": f"songs/{title}/audio.mp3"},
                "imageKey": {"S": f"songs/{title}/image.jpg"},
            }
        }
        for title in titles
    ]
    return {
        "Item": {"id": {"S": "catalog"}, "version": {"N": "1"}, "songs": {"L": songs}}
    }


def test_returns_the_songs_in_catalog_order(player):
    stub_catalog(player, catalog_item("Two", "One"))

    response = player.handler({}, None)

    assert response["statusCode"] == 200
    assert response["headers"] == {"Content-Type": "application/json"}
    base = "https://cdn.example.com/songs"
    assert json.loads(response["body"]) == {
        "song_ids": ["Two", "One"],
        "song_list": ["Two", "One"],
        "audio_urls": [f"{base}/Two/audio.mp3", f"{base}/One/audio.mp3"],
        "image_urls": [f"{base}/Two/image.jpg", f"{base}/One/image.jpg"],
        "current_title": "Two",
        "current_audio_url": f"{base}/Two/audio.mp3",
        "current_image_url": f"{base}/Two/image.jpg",
    }


@pytest.mark.parametrize("response", [{}, catalog_item()])
def test_fails_when_there_are_no_songs(player, response):
    stub_catalog(player, response)

    with pytest.raises(RuntimeError, match="No songs found in catalog-test"):
        player.handler({}, None)
