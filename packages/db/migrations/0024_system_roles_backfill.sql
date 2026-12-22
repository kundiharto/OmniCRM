-- ADR-0027: peran sistem per workspace + tautkan user lama (permissions NULL = ikut bawaan katalog)
INSERT INTO "roles" ("workspace_id", "key", "name", "description", "base_role", "level", "data_scope", "channel_access")
SELECT w."id", s."key"::role, s."name", s."description", s."key"::role, s."level", 'workspace', s."channel_access"
FROM "workspaces" w
CROSS JOIN (VALUES
  ('admin', 'Admin', 'Akses penuh. Tidak dapat diubah agar workspace tidak terkunci.', 100, 'all'),
  ('supervisor', 'Supervisor', 'Semua channel, kampanye, laporan, dan pengawasan tim.', 50, 'all'),
  ('agent', 'Agent', 'Membalas chat di channel yang ditugaskan.', 10, 'assigned')
) AS s("key", "name", "description", "level", "channel_access")
ON CONFLICT DO NOTHING;
--> statement-breakpoint
UPDATE "users" u SET "role_id" = r."id"
FROM "roles" r
WHERE r."workspace_id" = u."workspace_id" AND r."key" = u."role" AND u."role_id" IS NULL;
