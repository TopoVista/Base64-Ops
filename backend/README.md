# LangGraph DevOps Agent API

This backend replaces the previous Node/Express AI server with FastAPI, LangGraph, LangChain, MongoDB, GitHub OAuth, and approval-gated DevOps operations.

## Local setup

```bash
cd backend
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
copy .env.example .env
uvicorn app.main:app --reload --port 8000
```

Set `MONGO_URI`, GitHub OAuth credentials, `JWT_SECRET`, and optionally `OPENAI_API_KEY`.

## RAG

- Repo code, Docker files, CI config, docs, and runbooks are indexed into `rag_chunks`.
- With `OPENAI_API_KEY`, indexing uses MongoDB Atlas Vector Search through `langchain-mongodb`.
- Without `OPENAI_API_KEY`, the API falls back to keyword retrieval so local development still works.

## DevOps safety

- Read-only diagnostics can run immediately.
- Mutating actions pause through LangGraph human-in-the-loop approval before execution.


### Pausing approved patch actions during a paired rollout

Set `PATCH_DELIVERY_MODE=read-only` on the existing API service, deploy the
reviewed code, drain old instances/in-flight approvals, and verify the public
`/system/capabilities` reports patch delivery disabled before proceeding. This
server-owned control refuses an approved draft PR or candidate verification
dispatch with HTTP 503 before consuming a pending approval or initiating a
branch, PR, or workflow dispatch. It does not fabricate a delivery receipt.
Existing results and ordinary read-only investigations remain available.
The synthetic browser demo does not invoke these endpoints.

Production/hosted instances default to read-only when the setting is omitted;
local development/tests retain the previous enabled default when omitted.
Use the exact value `enabled` only after the paired release, prerequisites and
operator approval are confirmed, with normal per-action authorization unchanged.
Unknown/empty modes or ambiguous environments fail closed; do not use the flag
as a global write freeze or to infer that already running work was cancelled.
`EXECUTION_MODE=disabled` separately blocks active repository code validators,
not approved remote patch actions. No additional Render resources are needed.
