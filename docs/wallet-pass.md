# Apple Wallet pass for an entry

Written for Giulia (webmaster of the Southwest Bowls Division). Status: built, SWITCHED OFF, never tried on a real iPhone. It cannot be tried until the signing certificate is in Vercel (see "Switching it on").

## What it is

After a player's entry is paid (PayPal, or the director has marked the check or cash received), the entry page can show an **Add to Apple Wallet** button. It gives the player a real Wallet pass, an event ticket, in the Wallet app on their iPhone, iPad or Mac:

- the tournament name, the date and the venue on the front
- the team number (or "After the draw" until the director sets it) and the green, if one was chosen
- a QR code that holds only the **entry reference** (for example `K7M2PQ4X`), nothing else
- on the back: every player with their position, the entry reference, "Show this at check-in", the tournament director's contact and the event page address (both already public on the website), and the line "Money is not shown on this pass."
- the colour follows the tournament, as in the app: women pink, men blue, mixed yellow, open grey; the text colour is chosen so it can be read

It never shows payment status or any amount. The picture badge (**Save image**) is unchanged and stays for Android and for people who prefer a picture.

## How it works (plain words)

1. The player taps **Add to Apple Wallet**. The app asks our server for a download address (`POST /api/entries/pass-link`, signed-in owner only, the entry must be paid or received).
2. The server answers with an address that works for **10 minutes** and only for that one entry. It is signed, so nobody can change the entry number or the time.
3. The app opens that address in the phone's own browser. The server checks the signature and the time, checks again that the entry is still paid and not refunded, builds the pass, signs it with the Division's certificate, and sends it. iOS then shows its own "Add to Wallet" sheet.
4. A wrong, changed or old address gets a plain "This link does not work" page, never any details.

This is part of the one entry function (`api/entries/[action].js`). No new function file, so the site stays at 11 of 12 on Vercel.

The code: `api/entries/_lib/wallet.js` (the pass, the zip, the signing, the links), two actions in `api/entries/_lib/router.js`, the button in `assets/app/entry.js`, the device check in `assets/app/entry-logic.js`, the small pictures in `assets/wallet/`, the tests in `tests/wallet-pass.test.js`.

## Library choice

`node-forge` only (added to `package.json`). It is the library that does the one thing Node cannot do by itself, the PKCS#7 signature that Apple requires. Licence: BSD-3-Clause or GPL-2.0, we use it under BSD-3-Clause. Size about 1.7 MB unpacked. We did not use `passkit-generator` (MIT, itself built on node-forge) because it also pulls in `joi` (about 1.9 MB) and a zip package for jobs that take about 40 lines here, and our own version is easy to test with a throwaway certificate. The finished file was also checked with OpenSSL (`openssl smime -verify`) and `unzip -t`.

## Settings in Vercel (names only; never put the values in git, chat or email)

| Name | What it is |
|---|---|
| `WALLET_PASS_CERT_PEM_BASE64` | the pass certificate (public, a `.pem` file), as base64 text |
| `WALLET_PASS_KEY_PEM_BASE64` | the pass certificate's private key (a SECRET, an unencrypted `.pem` file), as base64 text. Make this one a **Sensitive** variable in Vercel |
| `WALLET_WWDR_PEM_BASE64` | Apple's public intermediate certificate (WWDR), as base64 text |
| `WALLET_LINK_SECRET` | any long random string (40 or more characters); it signs the 10 minute links |
| `WALLET_PASS_TYPE_ID` | optional; default `pass.org.swlawnbowls.app.entry` |
| `WALLET_TEAM_ID` | optional; default `M2U3QLS444` |

The two ids are public and are the defaults, so you normally set only the first four. If any of the first four is missing, the wallet answers "Apple Wallet is not set up yet" and everything else in entries keeps working. The settings also need `ENTRIES_IN_APP` = `on` and `ENTRIES_PUBLIC_URL` (see `docs/in-app-entry.md`), because the download address is built from `ENTRIES_PUBLIC_URL`.

### How to make the values (on your Mac, in Terminal)

The files live in `/Users/giuliagallo/Developer/sw-bowls-app/assets-private/wallet/` with these exact names: `wallet-pass-private-key.pem` (the private key), `pass-cert.pem` (the pass certificate) and `wwdr.pem` (Apple's intermediate certificate). Nothing reads them except you. Each one is copied as text with `base64`:

1. **The private key** (the secret one): `base64 < wallet-pass-private-key.pem | pbcopy`, then paste into Vercel as `WALLET_PASS_KEY_PEM_BASE64` and tick **Sensitive**.
2. **The pass certificate:** `base64 < pass-cert.pem | pbcopy`, then paste as `WALLET_PASS_CERT_PEM_BASE64`.
3. **Apple's intermediate certificate:** `base64 < wwdr.pem | pbcopy`, then paste as `WALLET_WWDR_PEM_BASE64`. (If you only have Apple's `.cer` file, `base64 < AppleWWDRCAG4.cer | pbcopy` also works.)
4. **The link secret.** Any long random text, for example the output of `openssl rand -hex 32 | pbcopy`. Paste it as `WALLET_LINK_SECRET`.
5. The key and the certificate must belong together (the certificate was made from a signing request created with that key). If they do not match, the wallet answers "not working right now" and nothing else is affected.
6. Keep the key file somewhere safe and private (the `assets-private` folder is not in the repository). Do not email it or paste it into chat.

Set them on a **Preview** deployment first, then Production when it works.

## Switching it on (in this order)

1. The entry feature itself is on (all the steps in `docs/in-app-entry.md`).
2. The Vercel settings above exist.
3. In `assets/app/app.js` change `var ENTRY_WALLET_ON = false;` to `true`, and bump `VERSION` in `sw.js`. (The test `ENTRY_WALLET_ON ships false` must then be changed too.)
4. Try it (next section).

The button also needs an iPhone, iPad or Mac (Safari). On Android and Windows the button does not show; the picture badge is there for them.

## How to test with a real iPhone

1. On a Preview deployment with the settings in place and `ENTRY_WALLET_ON` set to true in that preview, make a test entry for a test tournament and pay it (PayPal sandbox, or a check the director marks received).
2. Open the entry on the iPhone, in Safari first (the web app), then in the store app. Tap **Add to Apple Wallet**.
3. iOS should show the pass with an **Add** button. Check: tournament, date, venue, team number "After the draw", green, the colour, the logo, the back with every player and the reference.
4. Set a team number as director; add a new pass (it does not update yet, see below) and check the number shows.
5. Open the QR code full screen and scan it with another phone: it should read the entry reference only.
6. Try an old link (wait 10 minutes and reload the download address): a plain "This link does not work" page.
7. Mark the entry refunded and try again: the button no longer shows and an old link no longer works.
8. If iOS says the pass cannot be added, the usual causes are: the certificate does not match the Pass Type ID or team id, the WWDR certificate is the wrong generation, or the certificate has expired.

In the store app, the code opens the address in a Capacitor Browser tab if that plugin is in the app, and otherwise changes the page address (as the PayPal button does). Whether the wrapped app then shows the Add to Wallet sheet has not been tried; a Safari tab is the sure way. If it does not, add the Capacitor Browser plugin in the next app build.

## Certificate expiry: REMINDER

The Pass Type ID signing certificate **expires on January 15, 2028**. Put a reminder in your calendar for **December 15, 2027**: make a new certificate in the Apple developer account for the same Pass Type ID, save the new certificate as `pass-cert.pem` (the key stays the same if you reuse the same signing request, otherwise save the new key too), replace `WALLET_PASS_CERT_PEM_BASE64` (and `WALLET_PASS_KEY_PEM_BASE64` if the key changed) in Vercel, and try one pass. Passes already in people's wallets keep working after the certificate expires; only new passes cannot be made. The WWDR certificate also has an end date; check it when you renew.

## What remains

- **Google Wallet** (Android). Not built. Needs a Google Wallet API issuer account (free) and a service account; the same data and the same router, a new action.
- **Updates when the team number arrives.** Today the pass is made when the player taps the button, so a pass added before the draw says "After the draw" and does not change by itself. Updating existing passes needs Apple's push web service: a `webServiceURL` and an `authenticationToken` in the pass, the register and unregister endpoints, and a push to Apple when the director sets the team number. That is a bigger piece and needs a place to store device registrations (a database table). Until then the player can remove the pass and add it again, or the director's number appears in the app and on the picture badge.
- **Official button artwork.** The button is a plain black pill with the words "Add to Apple Wallet" and a wallet icon. Apple requires its official "Add to Apple Wallet" badge for public use. Download it from Apple's Wallet guidelines (developer.apple.com/wallet/add-to-apple-wallet-guidelines/) and replace the button in `walletBlock` in `assets/app/entry.js` before the public release. There is a TODO there.
- **Privacy wording.** Needs to go to John and Linda with the rest of the privacy text. Suggested sentence: "If you add your entry to Apple Wallet, the pass holds your team's names, the tournament, the venue, your team number and your entry reference, and it is kept on your own phone. It does not hold your email, your phone number or any payment details. We do not keep a copy of the pass."
- **Strip image or the tagline banner.** Optional; the pass has the small logo only for now. The logo pictures are made from `assets/app/swd-logo.png` and kept in `assets/wallet/`; a cleaner transparent logo would look better.

## What was not verified

- Never added to a real iPhone or Wallet, because the real certificate is not in Vercel (and is never seen by the code in this repository). What was checked: the zip opens (`unzip -t`), the manifest hashes match, and the signature verifies with OpenSSL and in the tests, using a throwaway certificate made on the spot.
- Whether Apple accepts the layout, the colours and the images on a real device.
- Whether Vercel packs the six small pictures from `assets/wallet/` with the function (the code reads them the same way it reads `events-data.json`). Check on the first Preview: if the pass answers "Apple Wallet is not working right now", look at the function log for a missing file.
- The signing was checked with a PEM key and certificate made on the spot (a scratch `.pkpass` verified with OpenSSL before the change to PEM files; the tests now cover it with a throwaway PEM pair).
