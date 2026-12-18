"""This script will upload the necessary files for the
website to the specified bucket.
"""

import os

import boto3

aws_region = os.environ.get("AWS_REGION")
bucket_name = os.environ.get("BUCKET_NAME")
access_key_id = os.environ.get("AWS_ACCESS_KEY_ID")
secret_access_key = os.environ.get("AWS_SECRET_ACCESS_KEY")
excluded_paths = ["icons", ".DS_Store"]

paths_to_upload = []
objects_to_upload = []

content_type = {
    "html": "text/html",
    "css": "text/css",
    "js": "application/javascript",
    "png": "image/png",
    "svg": "image/svg+xml",
    "ico": "image/x-icon",
}

path = "../../static"  # Path of the directory of files to upload
items = os.listdir(path)

s3 = boto3.client(
    "s3",
    region_name=aws_region,
    aws_access_key_id=access_key_id,
    aws_secret_access_key=secret_access_key,
)

# Add items to paths_to_upload if they are not in the excluded_paths list
for item in items:
    if item not in excluded_paths:
        paths_to_upload.append(item)

for item in paths_to_upload:
    # check if item is file or a directory
    if os.path.isfile(f"{path}/{item}"):
        objects_to_upload.append(item)
    else:
        sub_items = os.listdir(f"{path}/{item}")
        # Add sub items to objects_to_upload if they are not in the excluded_paths list
        for sub_item in sub_items:
            if sub_item not in excluded_paths:
                objects_to_upload.append(f"{item}/{sub_item}")

# Browsers check pages, styles and scripts for changes on every visit (a quick
# "not modified" when nothing changed), so a deploy reaches everyone at once.
# CloudFront keeps its copy until the deploy invalidates it. Without a
# Cache-Control header, browsers guess, and can keep old files for weeks.
cache_control = {
    "html": "max-age=0, s-maxage=31536000",
    "css": "max-age=0, s-maxage=31536000",
    "js": "max-age=0, s-maxage=31536000",
}
default_cache_control = "max-age=86400, s-maxage=31536000"

print("Files to upload:")
for object in objects_to_upload:
    print(object)
    extension = object.split(".")[1]
    extra_args = {"CacheControl": cache_control.get(extension, default_cache_control)}
    if extension in content_type:
        extra_args["ContentType"] = content_type[extension]
    else:
        print(
            f"Content type for {object} not found. ContentType will need to be added to file manually in the S3 console."
        )
    s3.upload_file(f"{path}/{object}", bucket_name, object, ExtraArgs=extra_args)

print(f"Files uploaded to {bucket_name} successfully.")
