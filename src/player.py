"""Returns the song list for the player, in order, from the song catalog.

The catalog is a single DynamoDB item:

    {"id": "catalog", "version": 1, "songs": [{"id", "title", "audioKey", "imageKey"}]}
"""

import json
import os

import boto3

MEDIA_URL = f"https://{os.environ['MEDIA_DOMAIN']}"
table = boto3.resource("dynamodb", region_name="us-east-1").Table(
    os.environ["CATALOG_TABLE"]
)


def handler(event, context):
    # A consistent read, so that CloudFront can't cache the list from before a save.
    item = table.get_item(Key={"id": "catalog"}, ConsistentRead=True).get("Item")
    if not item or not item["songs"]:
        raise RuntimeError(f"No songs found in {table.name}")

    ids = [song["id"] for song in item["songs"]]
    titles = [song["title"] for song in item["songs"]]
    audio_urls = [f"{MEDIA_URL}/{song['audioKey']}" for song in item["songs"]]
    image_urls = [f"{MEDIA_URL}/{song['imageKey']}" for song in item["songs"]]

    return {
        "statusCode": 200,
        "headers": {"Content-Type": "application/json"},
        "body": json.dumps(
            {
                "song_ids": ids,
                "song_list": titles,
                "audio_urls": audio_urls,
                "image_urls": image_urls,
                "current_title": titles[0],
                "current_audio_url": audio_urls[0],
                "current_image_url": image_urls[0],
            }
        ),
    }
