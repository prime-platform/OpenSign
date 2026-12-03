# Local OpenSign for document-engine

A local OpenSign for testing document-engine's send path (ENG-386). It runs:

* the server from **this fork's source** (`apps/OpenSignServer`), so fork changes are included,
* the upstream web app image (`opensign/opensign:main`),
* MongoDB, a small Caddy proxy, and Mailpit, which catches every email OpenSign sends.
  Read them at **http://localhost:8025**; nothing leaves the machine.

Everything is plain HTTP on **http://localhost:3001**: the web app, the signing links, and the API
under `/api/app`. The API is also published directly on **http://localhost:8081/app** for
document-engine. It uses 8081 rather than 8080 because the server calls itself on `localhost:8080`
inside its container, and 8080 is often taken on a laptop.

Files are kept on the server's disk (`USE_LOCAL=true`), so no S3 is needed.

## Start

```sh
docker compose -f local-test/docker-compose.yml up -d
# first start runs `npm ci` inside the container; wait for "opensign-server running on port 8080"
docker compose -f local-test/docker-compose.yml logs -f server
```

## Create the service account (once)

document-engine logs in as one OpenSign user that owns every agreement. Either open
http://localhost:3001/addadmin, or:

```sh
curl -s -X POST http://localhost:8081/app/functions/addadmin \
  -H 'X-Parse-Application-Id: opensign' -H 'Content-Type: application/json' \
  -d '{"userDetails":{"name":"Document Engine","email":"docengine@local.test",
       "password":"<choose one>","company":"Prime Local","jobTitle":"Service","phone":""}}'
```

`addadmin` only works while the instance has no admin yet.

## Send a document from document-engine

From the document-engine repository:

```sh
OPENSIGN_SERVER_URL=http://localhost:8081/app OPENSIGN_PUBLIC_URL=http://localhost:3001 \
OPENSIGN_USERNAME=docengine@local.test OPENSIGN_PASSWORD='<the password>' \
cargo test -p docgen-opensign --test live -- --ignored --nocapture
```

It prints one signing link per signer, and each signer's invitation email lands in Mailpit
(http://localhost:8025). Open a link in a browser, accept the disclosure, click the
signature box, sign, then **Finish**. Log in at http://localhost:3001 as the service account to
see the document's status.

## Reset

```sh
docker compose -f local-test/docker-compose.yml down -v   # -v also deletes the database and files
```
