# Alerts: keyless Google sign-in (one-time setup)

The alert sender never holds a Google key file. Vercel gives each call a short-lived identity token; Google trusts it
and lets the call act as the Firebase service account only to send notifications. Done once, in Google Cloud Shell
(console.cloud.google.com, project `sw-bowls`, the `>_` button at the top right).

Replace nothing below except where it says CHANGE. `PROJECT_NUMBER` is looked up for you.

```sh
gcloud config set project sw-bowls
PROJECT_NUMBER=$(gcloud projects describe sw-bowls --format='value(projectNumber)')
echo "project number: $PROJECT_NUMBER"

gcloud services enable iamcredentials.googleapis.com sts.googleapis.com fcm.googleapis.com

# 1. A pool that trusts Vercel for this one project (CHANGE the team slug if yours is not giulia-gallos-projects)
TEAM=giulia-gallos-projects
gcloud iam workload-identity-pools create vercel --location=global --display-name="Vercel"
gcloud iam workload-identity-pools providers create-oidc vercel \
  --location=global --workload-identity-pool=vercel \
  --issuer-uri="https://oidc.vercel.com/$TEAM" \
  --allowed-audiences="https://vercel.com/$TEAM" \
  --attribute-mapping="google.subject=assertion.sub" \
  --attribute-condition="assertion.sub == 'owner:$TEAM:project:swd-tournament-hub.vercel.app:environment:production'"

# 2. Let that Vercel project act as the Firebase service account (find its address first)
gcloud iam service-accounts list --format='value(email)'
SA=firebase-adminsdk-XXXXX@sw-bowls.iam.gserviceaccount.com   # CHANGE to the firebase-adminsdk address printed above
gcloud iam service-accounts add-iam-policy-binding "$SA" \
  --role=roles/iam.workloadIdentityUser \
  --member="principal://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/vercel/subject/owner:$TEAM:project:swd-tournament-hub.vercel.app:environment:production"
```

Then add these Vercel environment variables (plain "Config" values, none is secret):
`GCP_PROJECT_NUMBER` (printed above), `GCP_WIF_POOL=vercel`, `GCP_WIF_PROVIDER=vercel`, `GCP_SERVICE_ACCOUNT_EMAIL` (the SA address).
The public site and its /api are served by the Vercel project named `swd-tournament-hub.vercel.app` (see docs/succession-and-accounts.md), NOT `swd-google-calendar`; all environment variables go on that project. In that Vercel project, Settings > Security > "Secure backend access with OIDC federation" must be on, in Team mode.

If the pool commands are refused by an organization policy, the message names the policy; tell the webmaster.

## iPhone and iPad alerts

iPhones do not go through Firebase. The sender talks to Apple directly and needs a key from the Division's
Apple Developer account (webmaster does this once):

1. developer.apple.com, Certificates, Identifiers & Profiles, Keys: add a key with Apple Push Notifications service
   (APNs) switched on, for Sandbox and Production. Download the `.p8` file (Apple lets you download it only once) and
   note the Key ID. The Team ID is on the Membership details page.
2. In the same Vercel project as above, add `APNS_KEY_P8` (the whole text of the file; mark it Sensitive),
   `APNS_KEY_ID` and `APNS_TEAM_ID`. Redeploy. Never put the file or its text in git or in a chat.
3. Check with a TestFlight build: turn alerts on in App settings, then send a test alert. The answer shows
   `iosSent` and `iosFailed`, with Apple's reason in `iosError` when something fails.

Until those three values exist, iPhone phones are counted as `skippedIos` and nothing is sent to them.


## Alerts for saved tournaments

Phones with alerts on choose "Only tournaments I saved" (the default for newly turned-on alerts) or "Every tournament" under
More, App settings. Phones that turned alerts on before this choice existed keep "Every tournament". The saved tournament ids are
stored with the phone (`private.devices.event_ids`, from `member-platform/supabase/0013_devices.sql` and `0015_player_alerts.sql`;
no new SQL is needed) and are removed when alerts are turned off or the account is deleted.

- Date, time, postponed or cancelled and results alerts come from `events-data.json` and `results-data.json` (`.github/workflows/notify.yml`).
- Livestream alerts need a `start` time in `streams-data.json`. Add `"eventId": "<id from events-data.json>"` to the stream so phones that saved that tournament get it; without it only "Every tournament" phones do.
- Draw alerts (`.github/workflows/notify-draws.yml`, every 15 minutes) fire when a tournament gains a draw link (events-data.json, the `event_links` table, or an opened gated draw). Add the draw link when the draw is ready. The first run only records draws that already exist. It needs two repository variables, `SUPABASE_URL` and `SUPABASE_ANON_KEY` (the public values the app already carries); without them it does nothing.
