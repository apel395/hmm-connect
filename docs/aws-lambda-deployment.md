# AWS Lambda ZIP deployment

The normal FastAPI API is deployed as a ZIP package to AWS Lambda. Database migrations, historical imports, and other administrative jobs remain outside the request path and use `requirements-worker.txt` on the EC2 administration/database host.

## Lambda configuration

- Runtime: Python 3.13
- Architecture: x86_64
- Handler: `lambda_handler.handler`
- Memory: 1024 MB initially
- Timeout: 30 seconds initially
- Reserved concurrency: 10 initially
- Environment variables: use the same names consumed by `app.core.config`
- Network: attach Lambda to the VPC subnets that can reach both the primary and demo PostgreSQL databases on EC2

## Demo database routing

The public URL does not change. Configure `DEMO_DATABASE_URL` with the separate demo DB URL and `DEMO_USERNAMES` with the exact lower-case usernames from `config/demo_usernames.txt`. At `POST /api/v1/auth/login`, an exact allowlisted username authenticates against the demo DB and receives a signed `db=demo` claim. Every subsequent request uses that claim to select the database; all other accounts use the primary DB. The deploy workflow syncs this allowlist to the Lambda environment and verifies it after deployment.

Never point `DEMO_DATABASE_URL` at `DATABASE_URL`. If a demo username is configured but its database URL is missing, demo login fails closed with HTTP 503 instead of falling back to production data.

The 20 training accounts are:

`demo`, `demo.admin`, `demo.finance`, `demo.ap`, `demo.purchasing`, `demo.ho-purchasing`, `demo.warehouse`, `demo.store`, `demo.chef`, `demo.gm`, `demo.pmboss`, `demo.department`, `demo.auditor`, `demo.viewer`, `demo.batam`, `demo.pekanbaru`, `demo.duri`, `demo.zamped`, `demo.rumin`, `demo.hotel`.

They share one demo-only password. Choose and distribute it with the training group; the preparation script defaults to `12345` and accepts `--password` or `DEMO_TRAINING_PASSWORD`.

## Preparing the catering training demo

Run this only on the EC2 administration host after confirming the demo DB is migrated. Take a backup first because the command resets every demo table:

```bash
source .venv/bin/activate
export DEMO_DATABASE_URL='postgresql://.../erp_demo'
export DEMO_USERNAMES="$(tr -d '\r\n' < config/demo_usernames.txt)"
export DEMO_TRAINING_PASSWORD='12345'
pg_dump "$DEMO_DATABASE_URL" -Fc -f "/tmp/erp_demo_$(date +%Y%m%d%H%M%S).dump"
python scripts/prepare_catering_demo.py --confirm-demo-reset
```

The script refuses to run when `DEMO_DATABASE_URL` is missing or names the primary database, when the Alembic heads differ, or when `DEMO_USERNAMES` does not exactly match the checked-in allowlist. It copies a read-only snapshot of primary master data into the demo DB, then adds demo-only users, catering billing defaults, a Hotel F&B outlet with POS checkout settings and tables, catering invoices, a posted Hotel POS sale, and purchasing/AP/GL documents. The purchasing set includes completed PR approval history and one Batam PR pending Store, Chef, and PM/Camp Boss approval for live training. Primary data is never written.

For a single-account rotation without resetting the workspace, use the older guarded helper:

```bash
python -m scripts.seed_demo_account --username demo --confirm-demo-database
```

That helper refuses a target database with the same name as the primary DB and clears any active demo session when rotating the password. Short demo-only passwords require `--allow-weak-password`; never apply that flag to primary accounts.

## GitHub environment configuration

Create a GitHub environment named `production` and configure:

### Secret

- `AWS_LAMBDA_DEPLOY_ROLE_ARN`: IAM role assumed by GitHub Actions through OIDC. This role must also be allowed to call `lambda:GetFunctionConfiguration` and `lambda:UpdateFunctionConfiguration` on the deployed function so the workflow can sync `DEMO_USERNAMES`; see `infra/aws/github-deploy-lambda-config-policy.json`.

### Variables

- `AWS_REGION`: for example `ap-southeast-1`
- `AWS_LAMBDA_FUNCTION_NAME`: the deployed Lambda function name
- `AWS_LAMBDA_FUNCTION_URL`: optional Function URL used by the post-deployment `/health` smoke test

The workflow intentionally does not run Alembic. Run migrations from the EC2 administrative host before deploying application code that requires a new schema.

## Fresh database bootstrap

The recovered historical migration chain assumes that legacy base tables already exist. Do not run the historical chain against a brand-new empty database.

For the first initialization of a new empty database, run from the repository root on the EC2 administration host:

```bash
source .venv/bin/activate
python -m scripts.bootstrap_database --confirm-empty-database
```

The command refuses to run when any public table already exists. It creates the current schema from SQLAlchemy metadata, validates core tables, and stamps the database at the current Alembic head.

After this one-time bootstrap, every later schema change must use normal Alembic migrations:

```bash
alembic upgrade head
```

Do not run the bootstrap command again after application data exists.

Database passwords may contain URL-encoded characters such as `%40`. `alembic/env.py` escapes percent signs only when passing the URL through Alembic's ConfigParser; the value in `.env` remains normally URL-encoded.

## Dependency separation

- `requirements-api.txt`: dependencies packaged into Lambda
- `requirements-worker.txt`: Alembic, Excel import, tests, local Uvicorn, and administrative tooling

The workflow enforces a 200 MB uncompressed safety limit, below Lambda's 250 MB extracted ZIP limit.

### Historical invoice photo intake

Deploy the Receiving photo import migration before enabling the feature. Set
`RECEIVING_PHOTO_IMPORT_ENABLED=true` for the API and EC2 export worker and keep
the existing private `S3_BUCKET` and `S3_PREFIX` configured on both. The application
stores original photos under `receiving-photo-imports/` inside the document prefix.
The API needs document write and cleanup access and the worker needs document read
access. Review drafts and their Supporting Documents use the existing document access flow.

For photo processing, configure `RECEIVING_PHOTO_OPENAI_API_KEY` on EC2 and allow the worker to
reach `api.openai.com` over HTTPS. The optional `RECEIVING_PHOTO_OPENAI_MODEL`
defaults to `gpt-4.1-mini`. The worker sends invoice images to the OpenAI
Responses API with response storage disabled. Restart the existing export worker
after deploying the backend code. Photo extraction uses its own worker thread.
The demo database leaves photo import disabled.

For documents with multiple photos, the worker reads each page separately and
checkpoints successful pages. A failed import can be resumed by selecting the
same files in the same order and clicking **Read Photos**. The assembled report
includes review warnings for row numbering and discrepancies in printed totals
or tax. Finance confirms tax in AP.

For a release check, use a test user with Receiving create and post permissions
and a sample invoice with two delivery dates in open periods. Confirm two drafts,
scope-protected photo access, and idempotent save. Verify Item Master creation
with a system administrator using the standard BUY item form.

### HMM Connect AI assistant

The API Lambda uses `AI_ASSISTANT_OPENAI_API_KEY` when set. If that variable
is empty, it can use the existing `RECEIVING_PHOTO_OPENAI_API_KEY` on the same
Lambda. An EC2-only key does not carry over to Lambda.

With a configured key, the assistant is available to every signed-in
account by default. A legacy `AI_ASSISTANT_USERNAMES` value can be removed.
The function needs outbound HTTPS to `api.openai.com:443` from its VPC
subnets. `AI_ASSISTANT_OPENAI_MODEL` defaults to `gpt-4.1-mini` and must
support Structured Outputs.

The assistant sends the question and up to six recent turns with the built-in
workflow guide to the OpenAI Responses API using `store: false`. HMM Connect
records one audit event for each accepted request to enforce the per-account
limit of 30 requests per rolling hour, spaced at least 12 seconds apart. Audit
events contain no question or reply text. The assistant accesses no ERP
transaction records. It uses the existing audit table and requires no migration
or EC2 worker update.

For a smoke test, sign in as a regular user, ask how to use Receiving, and
ask a follow-up. Ask an unrelated question and verify that the assistant
redirects to HMM Connect guidance. The backend deploy workflow syncs
`AI_ASSISTANT_ENABLED` from the GitHub `production` environment variable,
defaulting to `true`. Set that variable to `false` and run the deployment
to disable access for all accounts. The deploy logs confirm whether a
supported key is configured on Lambda without printing its value.
