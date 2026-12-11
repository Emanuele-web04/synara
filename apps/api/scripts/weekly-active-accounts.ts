import { createAccountActivity } from "../src/accountActivity";
import { createDb } from "../src/db";

const databaseUrl = process.env.DATABASE_URL;
const key = process.env.ACCOUNT_ACTIVITY_HMAC_KEY?.trim();
if (!databaseUrl || !key) {
  console.error("Set DATABASE_URL and ACCOUNT_ACTIVITY_HMAC_KEY for the account API.");
  process.exitCode = 1;
} else {
  const { db, pool } = createDb(databaseUrl);
  try {
    console.log(JSON.stringify(await createAccountActivity(db, key).weeklyOpenings(), null, 2));
  } catch {
    console.error("Could not read the weekly active account total.");
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
