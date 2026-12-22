// Gives a user the ADMIN role, for the first admin: `make-admin <e-mail>`.
// They have to have signed in to the portal once.
import { makeAdmin, UserChangeError } from "../src/server/users/service";

import { connect } from "./connect";

const email = process.argv[2];
if (!email) {
    console.error("usage: make-admin <e-mail>");
    process.exit(2);
}

const { db, close } = connect();
try {
    const { name } = await makeAdmin(db, email);
    console.log(`${name} is an admin now.`);
} catch (error) {
    if (!(error instanceof UserChangeError)) throw error;
    console.error(error.message);
    process.exitCode = 1;
} finally {
    await close();
}
