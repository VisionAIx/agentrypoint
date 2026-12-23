# Agent identity

Anyone can write `ChatGPT-User` in a user agent. A signature is harder to copy: the agent signs its
request with a private key, publishes the public key at an address of its own, and the shop checks one
against the other. This is Web Bot Auth, an IETF draft built on HTTP Message Signatures (RFC 9421).

`@agentrypoint/agent-identity`, in `packages/agent-identity`, has both sides of it:

- for a shop: which agent sent a request, whether that is proven, and what a policy lets it do;
- for an agent: signing its requests, and the directory that publishes its keys.

It uses web standards only and has no dependencies, so it runs on Node, on Cloudflare Workers and in
a browser. It opens no connection by itself.

## What a signature proves, and what it does not

A valid signature proves one thing: whoever holds the private key made this signature, for this host,
within the last few minutes or hours. The agent's address says whose key it is.

It does not prove:

- **that the agent behaves well.** A key costs nothing to make. A verified agent can still be one you
  do not want.
- **that a customer asked for it.** The signature is about the sender, not about the person behind it.
- **that the request is as it was sent.** Most agents sign the host and their own address only. The
  path, the method and the body are then not covered.
- **that it is the first time you see it.** Until it expires, someone who has read a signed request
  can send the same signature again, to any path on the same host. The package does not remember the
  nonces it has seen. Keep to HTTPS, and do not write the signature headers to a log.

So use it to tell agents apart, and go on checking what each request does.

## Check a request

```ts
import {
  classifyAction,
  decide,
  DEFAULT_POLICY,
  fetchDirectory,
  identifyRequest,
} from '@agentrypoint/agent-identity';

const directory = fetchDirectory(fetch);

export async function check(request: Request) {
  const identity = await identifyRequest(request, { directory });
  const action = classifyAction(request.method, request.url);
  return { identity, action, decision: decide(DEFAULT_POLICY, identity.status, action) };
}
```

`identifyRequest` never throws. `request` can be a `Request`, or any object with `method`, `url` and
`headers`; Node's own header object will do. `url` is the whole address the client asked for. Behind a
proxy, give the public address and not the inner one, or no signature will match.

It reads each header once, and only so much of a request: a signature header, or a header that is
signed, of more than 8192 characters is refused as `malformed`. So is a request with more than 8
signatures, and a signature over more than 32 parts. Of the signatures marked `web-bot-auth` it looks
at the first three.

The answer has a `status`, the `agent`, the `key_id` and a `reason`:

| `status`       | What it means                                                  | `agent`                                               |
| -------------- | -------------------------------------------------------------- | ----------------------------------------------------- |
| `verified`     | A valid signature by a key that the agent's address publishes. | That address, such as `https://agent.example`.        |
| `likely_agent` | No signature, and a user agent that names a known agent.       | The name, such as `ChatGPT-User`. Anyone can send it. |
| `unverified`   | Neither, or a signature that could not be shown to be good.    | `null`                                                |

A signature that fails is `unverified`, whatever name the user agent gives. Most requests to a shop
are `unverified`, because **every person with an ordinary browser is**. It does not mean "bad".

### Reasons

| `reason`                | What happened                                                         |
| ----------------------- | --------------------------------------------------------------------- |
| `signature_valid`       | Everything checked out.                                               |
| `name_only`             | A known name in the user agent, and no signature.                     |
| `no_signature`          | No signature and no known name.                                       |
| `malformed`             | The signature's headers could not be read, or do not belong together. |
| `wrong_tag`             | None of the signatures is marked `web-bot-auth`.                      |
| `wrong_algorithm`       | It says it is not an Ed25519 signature.                               |
| `missing_parameter`     | `created`, `expires` or `keyid` is not there.                         |
| `site_not_covered`      | It does not sign the host, so it would fit any site.                  |
| `agent_not_covered`     | The request does not name the agent's address, or does not sign it.   |
| `bad_agent_address`     | The agent's address is not a plain `https` address.                   |
| `unsupported_component` | It signs a part of the request that this package does not read.       |
| `missing_component`     | It signs a header that the request does not have.                     |
| `not_yet_valid`         | It is dated more than 60 seconds ahead.                               |
| `expired`               | It is out of date.                                                    |
| `too_long`              | It would be good for more than 24 hours.                              |
| `no_directory`          | The agent's address gave no usable list of keys.                      |
| `unknown_key`           | The list does not hold the key.                                       |
| `key_out_of_date`       | It does, and says that the key is not in use now.                     |
| `signature_invalid`     | The signature does not match the request.                             |

### Fetching the keys

The address of the keys comes from the request, so anyone can name one. `fetchDirectory` therefore
asks only over HTTPS and only a name that looks public, follows no redirect, reads at most 64 KB and
20 keys, waits at most 5 seconds, and answers `null` when anything is wrong. The key that is printed
in RFC 9421 is not accepted.

A list is believed because it comes over TLS from the agent's own host. It can also be signed by the
keys in it. `fetchDirectory` then checks those signatures, and refuses the whole list when one of them
is wrong: made for another host, out of date, or over other text than the list. This is stricter than
the draft, which leaves the choice to the reader. It passes over, and does not count as wrong:

- a signature that names an algorithm other than Ed25519, or that has not the tag of a key directory;
- a signature by a key that is not in the list, when the list also holds a key of another kind or the
  same key twice. When all the keys in the list are different Ed25519 keys, it refuses the list.

A list with no signature is taken, and so is one that signs its host but not its text, as
Cloudflare's guide shows it. For these, and where every signature is passed over, TLS to the agent's
host is all that vouches for the keys.

Two things are left to you:

- **Keep the answers.** It asks again each time. Put a store of your own between the two, keep a list
  for some minutes and a failure for a shorter time, and limit how many new addresses you ask in a
  minute. Otherwise every request to your shop can make you send one.
- **Look at where the name leads.** It refuses an address written as a number and the names that are
  plainly internal, such as those that end in `.internal`, `.local`, `.svc` or `.consul`. That is not
  enough: anyone can point a name that looks public at a private address, and your own network can
  have names that look public. It cannot see which address a name resolves to. Where private addresses
  can be reached, give it a `fetch` that checks the address it connects to, or that cannot reach them.

`directory` can also be a function of your own that gives the keys of the agents you know, and `null`
for all others. Then nothing is fetched.

## Decide what each may do

`classifyAction(method, address)` reads from a request's address what it is for: `discovery` (reading
pages and products), `basket`, `account`, `checkout`, or `other`. It knows the usual addresses of
Shopify, WooCommerce, Magento, PrestaShop and OpenCart, and the words for them in the main European
languages, and takes the stricter meaning where an address has two. It knows the addresses in the
table by which the engine itself refuses to place an order, also when they are encoded once or twice.
There are two differences. A page that is only read, with "module" and "validation" inside longer
names, such as `/products/led-module-validation-kit`, is no checkout here. And something sent to one of
the customer's own orders by its number, such as `/account/orders/12/return`, is `account`, unless the
address speaks of paying. An address of more than
8192 characters is not read, and is a `checkout`.

It goes by the method and the address alone, so it can be wrong about a shop with addresses of its
own. Try it on yours first. It can be too strict: a page about a payment company or about paying, such
as `/klarna` or `/info/payment`, can be read as a checkout, and so can `/order-66` or a form that is
sent to `/orders/track`. **It cannot see an order that only the body of the request tells:**

- a GraphQL mutation, and a call to an agent protocol such as MCP. Both are `other`, which the
  starting policy allows. If your shop takes orders there, do not leave them to this policy;
- a Shopify cart form that is sent with its checkout button, which is `basket`;
- WooCommerce's checkout form on a page whose name is not a word for a checkout;
- several requests sent as one: WooCommerce's `/wp-json/wc/store/v1/batch`, which is `basket`, and
  WordPress's `/wp-json/batch/v1`, which is `other`.

Nor does it see a method that a header changes.

A policy says what each kind of sender gets for each action: `allow`, `ask` or `deny`. The starting
one:

|                | `discovery` | `basket` | `account` | `checkout` | `other` |
| -------------- | ----------- | -------- | --------- | ---------- | ------- |
| `verified`     | `allow`     | `allow`  | `ask`     | `ask`      | `allow` |
| `likely_agent` | `allow`     | `allow`  | `ask`     | `deny`     | `allow` |
| `unverified`   | `allow`     | `allow`  | `ask`     | `deny`     | `allow` |

`decide` only answers. Your server is what lets the request through, asks a person, or refuses.

**Do not put this policy in front of all your visitors.** The people who buy from you are
`unverified`, and it would refuse them the checkout. Use it where only agents come, such as an API
for agents, or for requests you already take to be an agent's.

`parsePolicy` reads a policy that was saved as JSON. It gives `null` unless every rule is there, is
one of the three answers, and has a name it knows, so a misspelt rule is not passed over.

## Sign your own requests

Make a key once, and keep the private half where you keep your other secrets:

```ts
const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
  'sign',
  'verify',
])) as CryptoKeyPair;
const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
```

Then sign each request as you send it:

```ts
import { createSigner } from '@agentrypoint/agent-identity';

const signer = await createSigner({ privateJwk, agentUrl: 'https://agent.example' });
const address = 'https://shop.example/products/tea';
await fetch(address, { headers: await signer.headersFor(address) });
```

`createSigner` rejects when the key or the address cannot be used, and its message does not repeat
the key. A signature is good for 60 seconds unless you set `ttlSeconds`. It fits any request to that
host until then, so make a new one for each request and never send it to another host. Send the
request without following redirects by itself, or the headers may go along to wherever it leads.

`Signature-Agent` is sent as a plain string, `"https://agent.example"`. The current draft writes it
as a dictionary and lets a verifier go on reading the plain string, which is the only form Cloudflare
reads today. `identifyRequest` reads both.

### Publish the keys

At `https://agent.example/.well-known/http-message-signatures-directory`, answer with status 200 and
what `signDirectory` gives:

```ts
import { signDirectory } from '@agentrypoint/agent-identity';

export async function keyDirectory(): Promise<Response> {
  const { body, headers } = await signDirectory({
    privateJwks: [privateJwk],
    authority: 'agent.example',
  });
  return new Response(body, { headers: { ...headers, 'Cache-Control': 'public, max-age=3600' } });
}
```

The answer holds the public keys only. Each of them signs it, over the host and the text of the list.
A reader who checks the signatures can tell when the list was copied to another host or changed. A
reader who does not check them has only the TLS connection to your host to go by. The signatures are
good for a day, so make the answer again before that. Send the text without compressing it: the
digest that is signed is over the bytes you send.

To change a key, list the old and the new one together (`privateJwks: [newKey, oldKey]`), wait until
every copy of the old list is out of date, sign with the new key, and take the old one out once its
last signature has expired.

## Sign a test run

Code that uses the engine's packages can have a run sign its requests, so that the shop it tests can
tell the run from everyone else and let it through its bot protection:

```ts
import { createSigner } from '@agentrypoint/agent-identity';
import { runCheck } from '@agentrypoint/runner';

const signer = await createSigner({ privateJwk, agentUrl: 'https://agent.example' });
const summary = await runCheck(journey, { outDir: 'runs', env: process.env, signer });
```

`signer` can be any object with a `headersFor(url)` that gives the three headers. The `agentrypoint`
command does not sign.

- **Only the tested site gets a signature.** That is the journey's `site` with the other hosts of the
  same registrable domain. A domain in `allow_domains` gets none, nor does any other host that a page
  loads from.
- **The page that a redirect leads to is asked for without one**, on the tested site too. If your
  shop sends visitors from `example.com` to `www.example.com`, give the second as the journey's
  `site`.
- **WebSockets are not signed.** Nor is a request to which the page has already added a signature of
  its own: it goes out as the page made it.
- **A signer that fails costs only the signature.** If it throws, gives something else, or takes more
  than 250 ms, that request is sent without one and the run goes on.
- **A run may do no more than it could.** Every rule in the [security model](security.md) holds, and
  nothing that they refuse is signed. A request that waits for its signature is held to what was true
  when it was sent and to what is true when it goes. So a slow signer can cause a refusal, when the
  page reaches the payment step in that moment. It cannot prevent one.
- **A signed request looks a little different.** Its headers are in alphabetical order, which is not
  the order Chromium sends them in.

A signature does not open a door by itself. The shop, or the bot protection in front of it, has to
know the agent's address and choose to let it in.
