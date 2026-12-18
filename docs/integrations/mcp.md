# MCP access for assistants

Assistants (Claude and others) get **read-only** CRM access through Twenty's built-in MCP server.
They never get n8n, the State sheet or the provider keys; any change still goes through the
workbench, where approvals and suppression apply.

- Endpoint: `https://<twenty host>/mcp` (Streamable HTTP; verified on Twenty v2.9.0: `initialize`
  and `tools/list` answer with Twenty's tool catalogue).
- Auth: `Authorization: Bearer <API key>`. Permissions follow the key's role.
- Role: `node scripts/setup-twenty-mcp.mjs` creates **Assistant (read-only)**: read all records; no
  update, delete, destroy or settings. Twenty v2.9 lets only a signed-in admin create API keys, so
  create the key in Twenty → Settings → APIs & Webhooks with that role and a 90-day expiry.
- OpenGTM also ships an MCP server (`--profile mcp`); if used, give it a token scoped to reading
  leads only and keep it on the private network.

Rule: MCP is for lookups. Anything that writes, sends or merges goes through n8n and the workbench.
