/*
 * Resolve an app's numeric App Store Connect "Apple ID" (ADAM ID) from its
 * bundle ID, using the same App Store Connect API key the release workflow
 * already uses for altool.
 *
 * Why: with API-key auth (--apiKey/--apiIssuer), `altool` can no longer map a
 * bundle ID to the app's Apple ID and fails with "Cannot determine the Apple ID
 * from Bundle ID '…' and platform 'MAC_OS'. (19)". It must be passed the numeric
 * Apple ID via --apple-id. This script looks that number up so the workflow does
 * not need it hardcoded as a secret.
 *
 * Usage:   node scripts/asc-app-id.mjs <bundleId>
 * Env:     ASC_KEY_ID, ASC_ISSUER_ID, and the key file at
 *          ~/.appstoreconnect/private_keys/AuthKey_<ASC_KEY_ID>.p8
 * Output:  the ADAM ID on stdout (nothing else); diagnostics go to stderr.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const fail = (msg) => {
    console.error(`asc-app-id: ${msg}`)
    process.exit(1)
}

const bundleId = process.argv[2]
const keyId = process.env.ASC_KEY_ID
const issuer = process.env.ASC_ISSUER_ID
if (!bundleId) fail("missing <bundleId> argument")
if (!keyId || !issuer) fail("ASC_KEY_ID and ASC_ISSUER_ID must be set")

const keyPath = path.join(
    os.homedir(),
    ".appstoreconnect",
    "private_keys",
    `AuthKey_${keyId}.p8`,
)
let privateKey
try {
    privateKey = fs.readFileSync(keyPath, "utf8")
} catch (e) {
    fail(`cannot read API key at ${keyPath}: ${e.message}`)
}

// Build and sign an ES256 JWT for the App Store Connect API. dsaEncoding
// "ieee-p1363" yields the raw r||s signature JWT requires (Node's default is
// DER, which the API rejects).
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url")
const now = Math.floor(Date.now() / 1000)
const signingInput =
    `${b64({ alg: "ES256", kid: keyId, typ: "JWT" })}.` +
    b64({ iss: issuer, iat: now, exp: now + 300, aud: "appstoreconnect-v1" })
let signature
try {
    signature = crypto
        .sign("sha256", Buffer.from(signingInput), {
            key: privateKey,
            dsaEncoding: "ieee-p1363",
        })
        .toString("base64url")
} catch (e) {
    fail(`failed to sign JWT: ${e.message}`)
}
const jwt = `${signingInput}.${signature}`

const url =
    "https://api.appstoreconnect.apple.com/v1/apps" +
    `?filter[bundleId]=${encodeURIComponent(bundleId)}&limit=1`
const res = await fetch(url, { headers: { Authorization: `Bearer ${jwt}` } })
if (!res.ok) {
    fail(`App Store Connect API HTTP ${res.status}: ${await res.text()}`)
}
const json = await res.json()
const id = json?.data?.[0]?.id
if (!id) {
    fail(
        `no App Store Connect app found for bundleId "${bundleId}" ` +
            `(check the app exists and the API key has access). ` +
            `Response: ${JSON.stringify(json)}`,
    )
}
process.stdout.write(String(id))
