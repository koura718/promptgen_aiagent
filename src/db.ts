import type { Extracted } from "./gemini";

export type DbEnv = { DB: D1Database };

export async function findCached(
  env: DbEnv,
  userKey: string,
  imageSha: string,
  hintSha: string
) {
  const row = await env.DB.prepare(
    `SELECT id, extracted_json, prompt_en, image_r2_key, created_at
     FROM generations
     WHERE user_key=? AND image_sha256=? AND hint_sha256=?
     LIMIT 1`
  ).bind(userKey, imageSha, hintSha).first();

  return row ?? null;
}

export async function insertGeneration(
  env: DbEnv,
  rec: {
    id: string;
    userEmail: string;
    userKey: string;
    imageR2Key: string;
    imageSha: string;
    hintSha: string;
    hintText: string;
    extracted: Extracted;
    promptEn: string;
    createdAt: string;
  }
) {
  await env.DB.prepare(
    `INSERT INTO generations
     (id, user_email, user_key, image_r2_key, image_sha256, hint_sha256, hint_text, extracted_json, prompt_en, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    rec.id, rec.userEmail, rec.userKey, rec.imageR2Key, rec.imageSha,
    rec.hintSha, rec.hintText, JSON.stringify(rec.extracted), rec.promptEn, rec.createdAt
  ).run();
}
