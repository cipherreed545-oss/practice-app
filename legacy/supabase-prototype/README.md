# Deploying the practice app

1. Create a Supabase project and choose the Mumbai (ap-south-1) region if offered. Enable MFA for admin accounts.
2. In the SQL editor, run `schema.sql`, then `seed_schema_version.sql`.
3. In Authentication > Users, create an account for each practitioner and data entry operator.
4. Create each practice and link its users (run once per practice, in the SQL editor):
   ```sql
   insert into organizations(name) values ('Dr Example Clinic') returning id;
   insert into memberships(user_id, org_id, role) values ('<user id>', '<org id>', 'practitioner');
   -- roles: admin, practitioner, data_entry
   ```
5. In `index.html`, replace `PASTE_PROJECT_URL` and `PASTE_ANON_KEY` with your project's URL and anon (public) key. Never put the service-role key in this file.
6. Host `index.html` on any static host.
7. Test isolation before real use: make two practices with one user each, and confirm neither can see the other's patients or visits.

Changing the form: edit the config (`ayurveda_form_config.json`), regenerate `index.html` and the JSON Schema, and add the new schema as a new row in `schema_versions` with a new version number.

Not included yet: a screen for practitioners to review and verify drafts, visit lists and search, scan upload, formulary management screen, database-level JSON Schema validation (optional `pg_jsonschema`), logging of record views (the audit log records only inserts and updates), patient consent capture, and users who belong to more than one practice.
