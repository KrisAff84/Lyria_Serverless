# Admin tier

The backend for the admin page (`static/lyria`), for dev and prod:

- **Cognito** signs in with Google only. The first sign in creates a Cognito
  user, and the sign-up check (`src/signup_check.py`) refuses anyone whose
  verified Google email isn't in `admin_emails`. Google's 2-Step Verification is
  the MFA.
- **API Gateway** only passes requests with a current ID token from that
  environment's Cognito on to the admin Lambda (`src/admin.py`), which checks
  the email again on every request.
- **Storage bucket settings** let the browser upload with the Lambda's signed
  URLs, and empty `uploads/` after a day and `trash/` after 30 days.

It has its own state, and only reads what the other tiers made.

## First-time setup

### 1. Check the storage buckets

`storage.tf` replaces the buckets' CORS and lifecycle rules. Both commands
should say there's no configuration. If either shows rules, add them to
`storage.tf` first.

```sh
for env in dev prod; do
  aws s3api get-bucket-cors --bucket lyria-storage-2024-$env --profile kris84
  aws s3api get-bucket-lifecycle-configuration --bucket lyria-storage-2024-$env --profile kris84
done
```

### 2. Create the Google OAuth client

In the [Google Cloud console](https://console.cloud.google.com/), create a
project (or use an existing one), then open **Google Auth Platform**:

1. **Branding**: an app name (such as "Meet The Afflerbaughs Admin") and your
   email as the support and developer contact.
2. **Audience**: External, and leave it in **Testing**. Add each admin's Google
   account under **Test users**: in Testing, Google refuses everyone else, which
   is one more lock on the door.
3. **Data access**: add the `openid` and `.../auth/userinfo.email` scopes.
4. **Clients** → **Create client** → **Web application**:
   - Authorized JavaScript origins:
     - `https://meettheafflerbaughs-admin.auth.us-east-1.amazoncognito.com`
     - `https://meettheafflerbaughs-admin-dev.auth.us-east-1.amazoncognito.com`
   - Authorized redirect URIs:
     - `https://meettheafflerbaughs-admin.auth.us-east-1.amazoncognito.com/oauth2/idpresponse`
     - `https://meettheafflerbaughs-admin-dev.auth.us-east-1.amazoncognito.com/oauth2/idpresponse`

   Keep the client ID and secret for the next step. Both environments share
   this one client.

### 3. Apply

```sh
cp admin.tfvars.example admin.tfvars   # Then fill it in. Git ignores it.
terraform init
terraform plan -var-file=admin.tfvars
terraform apply -var-file=admin.tfvars
terraform output admin_page_config
```

The plan should only create resources. The output's values go into
`static/lyria/config.js`. None of them are secret.

### 4. Try dev

Dev's site is plain HTTP, which Cognito won't sign in to, so dev's admin page
runs locally:

```sh
make dev-aws
```

Then open <http://localhost:8080/lyria/>. It has to be `localhost` on port
8080, as that's the address Cognito sends the browser back to.

## Adding or removing an admin

Change `admin_emails` in `admin.tfvars` (and the Google test users), then
apply. Removing someone locks them out straight away, even though their Cognito
user is still there. Delete it in the Cognito console to tidy up.
