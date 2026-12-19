-- Optional MCP tool filtering for the raw OAuth MCP proxy.
-- When enabled, the proxy hides official tools whose names start with agents_
-- from tools/list and rejects direct calls to them. Existing configs default off.
ALTER TABLE proxy_configs ADD COLUMN hide_agent_tools INTEGER NOT NULL DEFAULT 0;