import importlib

import pytest


@pytest.fixture
def signup_check(monkeypatch):
    monkeypatch.setenv("ADMIN_EMAILS", "Admin@Example.com, other@example.com")
    import signup_check

    return importlib.reload(signup_check)


def sign_up(source="PreSignUp_ExternalProvider", **attributes):
    return {
        "triggerSource": source,
        "request": {
            "userAttributes": {
                "email": "admin@example.com",
                "email_verified": "true",
                **attributes,
            }
        },
        "response": {},
    }


def test_lets_in_an_allowed_google_account(signup_check):
    event = sign_up(email="ADMIN@example.com")

    assert signup_check.handler(event, None) is event


@pytest.mark.parametrize(
    "event",
    [
        sign_up(email="someone@example.com"),
        sign_up(email_verified="false"),
        sign_up(email_verified=None),
        sign_up(source="PreSignUp_SignUp"),
        sign_up(source="PreSignUp_AdminCreateUser"),
    ],
)
def test_refuses_everyone_else(signup_check, event):
    with pytest.raises(PermissionError):
        signup_check.handler(event, None)
