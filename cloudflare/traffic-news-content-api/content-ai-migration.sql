CREATE TABLE IF NOT EXISTS content_ai_settings (id INTEGER PRIMARY KEY CHECK(id=1),enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),model TEXT NOT NULL,editorial_prompt TEXT NOT NULL DEFAULT '',updated_at TEXT NOT NULL);
INSERT INTO content_ai_settings VALUES(1,1,'@cf/qwen/qwen3.8-27b','',datetime('now')) ON CONFLICT(id) DO NOTHING;
