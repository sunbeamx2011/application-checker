# Sign up and sign in API

Both endpoints take a JSON body and need no `Authorization` header. The base URL is `https://pebbly-salon-discourse.ngrok-free.dev
`.

## Request body

Both endpoints use the same body.

| Field | Type | Rules |
| --- | --- | --- |
| `username` | string | Leading and trailing spaces are removed and it is lowercased. It must be 3–48 characters of `a-z`, `0-9`, `_`, `.` or `-`. `ms` is also accepted as a special case. |
| `password` | string | 12–128 characters |

```json
{ "username": "alice", "password": "a-long-password-123" }
```

## `POST /api/auth/signup`

This creates a **bidder** account with **Unallowed** status. The new account can't sign in until an admin allows it on the **Users** page. No token is returned.

### Response

**201 Created**

```json
{
  "username": "alice",
  "role": "bidder",
  "bootstrap": false,
  "blocked": true,
  "status": "unallowed"
}
```

| Status | When |
| --- | --- |
| 201 | Account created |
| 409 | `"That username is already registered."` This includes deleted usernames, which stay reserved. |
| 422 | The username or password fails validation |

### Example

```sh
curl -X POST https://pebbly-salon-discourse.ngrok-free.dev
/api/auth/signup \
  -H "Content-Type: application/json" \
  -d '{"username":"alice","password":"a-long-password-123"}'
```

## `POST /api/auth/signin`

This checks the credentials and returns a JWT session token that lasts 8 hours.

### Response

**200 OK**

```json
{
  "access_token": "<jwt>",
  "token_type": "bearer",
  "user": {
    "username": "alice",
    "role": "bidder",
    "bootstrap": false,
    "blocked": false,
    "status": "allowed"
  }
}
```

| Status | When |
| --- | --- |
| 200 | Signed in |
| 401 | `"Invalid or expired credentials."` The username doesn't exist, it was deleted, or the password is wrong. |
| 403 | `"An administrator must allow access to this account before you can sign in."` The account is Unallowed. |
| 422 | The username or password fails validation |

### Example

```sh
curl -X POST https://pebbly-salon-discourse.ngrok-free.dev
/api/auth/signin \
  -H "Content-Type: application/json" \
  -d '{"username":"alice","password":"a-long-password-123"}'
```

## Using the token

Send the token as `Authorization: Bearer <access_token>` on later requests, such as `GET /api/auth/me`.

- Every sign-in attempt goes into the audit log, whether it succeeds or fails.
- An admin can be signed in on several sessions at once. Each session ends at `POST /api/auth/signout` or after 8 hours.
- If an admin removes an account's access or changes its role, that account's existing tokens stop working.
