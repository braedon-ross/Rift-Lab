import { pbkdf2Sync, randomBytes } from "node:crypto";

function credential() {
  const password = randomBytes(24).toString("base64url");
  const salt = randomBytes(16);
  const digest = pbkdf2Sync(password, salt, 100000, 32, "sha256");
  return { password, digest: "pbkdf2-100k:" + salt.toString("hex") + ":" + digest.toString("hex") };
}

const names = process.argv.slice(2).map((name) => name.toLowerCase());
if (new Set(names).size !== names.length || names.some((name) =>
  !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(name) || name === "standalone-owner")) {
  console.error("Use unique usernames of up to 32 letters, numbers, underscores or hyphens, starting with a letter or number.");
  process.exit(1);
}

if (names.length) {
  const accounts = {};
  for (const name of names) {
    const { password, digest } = credential();
    accounts[name] = digest;
    console.log(name + " password: " + password);
  }
  console.log("RIFT_ACCOUNTS=" + JSON.stringify(accounts));
} else {
  const { password, digest } = credential();
  console.log("Owner password: " + password);
  console.log("RIFT_PASSWORD_HASH=" + digest);
}
console.log("RIFT_SESSION_SECRET=" + randomBytes(32).toString("hex"));
