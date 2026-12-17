"""Cognito pre sign-up trigger for the admin page's user pools.

Cognito calls this the first time someone signs in. It only lets in Google
accounts whose verified email is in ADMIN_EMAILS, and refuses every other way
of signing up. Raising an exception makes Cognito refuse the sign-up.
"""

import os

ADMIN_EMAILS = frozenset(
    email.strip().lower()
    for email in os.environ["ADMIN_EMAILS"].split(",")
    if email.strip()
)


def handler(event, context):
    if event.get("triggerSource") != "PreSignUp_ExternalProvider":
        raise PermissionError("Sign up isn't allowed")

    attributes = event.get("request", {}).get("userAttributes", {})
    email = str(attributes.get("email", "")).lower()
    verified = str(attributes.get("email_verified", "")).lower() == "true"
    if not verified or email not in ADMIN_EMAILS:
        raise PermissionError("This account isn't allowed")
    return event
