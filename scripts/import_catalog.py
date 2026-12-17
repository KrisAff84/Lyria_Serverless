"""One-time move of the song list into the new catalog table.

    AWS_PROFILE=kris84 uv run python scripts/import_catalog.py preview dev
    AWS_PROFILE=kris84 uv run python scripts/import_catalog.py write dev
    AWS_PROFILE=kris84 uv run python scripts/import_catalog.py check dev

preview  Show what would be imported. Changes nothing.
write    Import the songs. Refuses if the catalog already exists.
check    Compare what the old and new Lambdas return. Changes nothing.

The list comes from the original Lambda's own code, so it's exactly what that
environment shows today. Audio and image files aren't touched.
"""

import argparse
import json
import sys
import uuid
from pathlib import Path
from urllib.parse import urlsplit

import boto3
from botocore.exceptions import ClientError

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

import lambda_function  # noqa: E402

REGION = "us-east-1"


def get_current(env):
    """What the original Lambda returns for this environment."""
    event = {"stageVariables": {"bucket": f"lyria-storage-2024-{env}"}}
    body = json.loads(lambda_function.handler(event, None)["body"])
    del body["bucket_name"]  # The player never used it, so the new Lambda omits it.
    return body


def build_catalog(current):
    songs = zip(
        current["song_list"],
        current["audio_urls"],
        current["image_urls"],
        strict=True,
    )
    return {
        "id": "catalog",
        "version": 1,
        "songs": [
            {
                "id": str(uuid.uuid4()),
                "title": title,
                "audioKey": urlsplit(audio_url).path.lstrip("/"),
                "imageKey": urlsplit(image_url).path.lstrip("/"),
            }
            for title, audio_url, image_url in songs
        ],
    }


def write(env, catalog):
    table_name = f"lyria_song_catalog_{env}"
    table = boto3.resource("dynamodb", region_name=REGION).Table(table_name)
    try:
        table.put_item(
            Item=catalog,
            ConditionExpression="attribute_not_exists(id)",
        )
    except ClientError as error:
        if error.response["Error"]["Code"] != "ConditionalCheckFailedException":
            raise
        sys.exit(f"{table_name} already has a catalog. Nothing was changed.")
    print(f"Imported {len(catalog['songs'])} songs into {table_name}.")


def check(env, current):
    function_name = f"lyria-player-{env}"
    response = boto3.client("lambda", region_name=REGION).invoke(
        FunctionName=function_name, Payload=b"{}"
    )
    result = json.load(response["Payload"])
    if "FunctionError" in response:
        sys.exit(f"{function_name} failed: {result['errorMessage']}")

    new = json.loads(result["body"])
    different = [
        key for key in sorted(current | new) if current.get(key) != new.get(key)
    ]
    if different:
        sys.exit(f"The responses differ in: {', '.join(different)}")
    print(f"Match: both return the same {len(new['song_list'])} songs for {env}.")


def main():
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("action", choices=["preview", "write", "check"])
    parser.add_argument("env", choices=["dev", "prod"])
    args = parser.parse_args()

    current = get_current(args.env)
    if args.action == "check":
        check(args.env, current)
        return

    catalog = build_catalog(current)
    if args.action == "write":
        write(args.env, catalog)
        return

    for position, song in enumerate(catalog["songs"], start=1):
        print(f"{position:>2}. {song['title']}")
        print(f"    {song['audioKey']}\n    {song['imageKey']}")


if __name__ == "__main__":
    main()
