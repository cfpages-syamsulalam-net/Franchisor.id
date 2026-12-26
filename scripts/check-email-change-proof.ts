import assert from "node:assert/strict";
import { upsertD1User } from "../functions/_clerk-auth.js";
import { updateAccount } from "../functions/_profile-account.js";
import { createTestDb, makeD1 } from "../../Franchisee.id/scripts/db-fixtures";

// Nobody may take an address, or the role waiting on it, without proving they own it.
// Uses the shared schema and test database helpers from the sibling Franchisee.id checkout.
const env = {}; // no key: the injected stand-in is the only Clerk this test talks to

function clerkPerson(id: string, addresses: [string, string][]) {
  return {
    id,
    firstName: "Uji",
    lastName: "Coba",
    primaryEmailAddressId: `${id}_0`,
    emailAddresses: addresses.map(([emailAddress, status], i) => ({ id: `${id}_${i}`, emailAddress, verification: { status } })),
  };
}

async function main() {
  const db = createTestDb();
  const d1 = makeD1(db);
  db.prepare("INSERT INTO email_role_grants (id, email, email_normalized, role) VALUES (?, ?, ?, 'admin')")
    .run("grant_test", "waiting@example.invalid", "waiting@example.invalid");
  const adminRoles = (userId: string) =>
    (db.prepare("SELECT COUNT(*) AS n FROM user_roles WHERE user_id = ? AND role = 'admin'").get(userId) as { n: number }).n;

  const person = clerkPerson("clerk_a", [["mine@example.invalid", "verified"], ["second@example.invalid", "verified"]]);
  const user = await upsertD1User(d1, person, { appKey: "test" });
  const actor = { ...user, roles: [] };
  const calls: any[] = [];
  const clerk = {
    users: {
      getUser: async () => person,
      updateUser: async (_id: string, params: any) => {
        calls.push(params);
        return person;
      },
    },
  };
  const storedEmail = () => (db.prepare("SELECT primary_email FROM users WHERE id = ?").get(user.id) as { primary_email: string }).primary_email;

  const refused = await updateAccount(env, d1, actor, { email: "waiting@example.invalid", display_name: "Uji" }, clerk);
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).error, "EMAIL_NOT_VERIFIED");
  assert.deepEqual(calls, [], "Clerk is not written");
  assert.equal(storedEmail(), "mine@example.invalid", "D1 is not written");

  const accepted = await updateAccount(env, d1, actor, { email: "second@example.invalid", display_name: "Uji" }, clerk);
  assert.equal(accepted.status, 200);
  assert.ok(calls.some((call) => call.primaryEmailAddressID === "clerk_a_1"), "the proven address is made primary");
  assert.equal(storedEmail(), "second@example.invalid");

  const unproven = await upsertD1User(d1, clerkPerson("clerk_b", [["waiting@example.invalid", "unverified"]]), { appKey: "test" });
  assert.equal(adminRoles(unproven.id), 0, "an unproven address gets no role");

  db.prepare("DELETE FROM user_identities WHERE user_id = ?").run(unproven.id);
  db.prepare("UPDATE users SET primary_email = 'gone@example.invalid', clerk_user_id = 'gone' WHERE id = ?").run(unproven.id);
  const owner = await upsertD1User(d1, clerkPerson("clerk_c", [["waiting@example.invalid", "verified"]]), { appKey: "test" });
  assert.equal(adminRoles(owner.id), 1, "the proven owner still gets the role");
  console.log("email change proof check passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
