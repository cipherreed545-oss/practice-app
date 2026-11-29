# Breach-response runbook

For the founder, the on-call person and the lawyer. Print it, and keep a copy outside AWS: during an
incident AWS or email may not be available.

**Legal deadlines below are the author's understanding and must be confirmed by the lawyer before
any real data is held.** Fill in the contact table now, not during an incident.

## Contacts (fill in before go-live)

| Role | Name | Phone | Backup person |
|---|---|---|---|
| Incident lead (decides, communicates) | Founder | | |
| Technical lead (AWS, code) | | | |
| Lawyer | | | |
| Each practice's contact (one row per practice) | | | |
| AWS Support (case link) | | | |

## What counts as an incident

Treat any of these as a possible personal data breach and start this runbook:

- patient data seen, copied, changed or lost by someone not allowed to;
- a lost or stolen device that was signed in, or held exports or scans;
- leaked credentials: a password, access key, database password or storage key;
- an alarm: GuardDuty finding, unusual scan downloads, a spike in failed sign-ins, web firewall
  blocks, unexplained access-log activity;
- a report from a practice, a patient, a researcher or the press.

**When unsure, start the runbook.** Stopping later costs little; starting late can break the law and
the practices' trust.

## The first hour

1. **Write down the time** you learned of it, and keep a timeline from now on: time, what was seen,
   what was done, by whom. Use paper or a separate device if systems may be compromised.
2. **Call the incident lead and the technical lead.** One person leads; others report to them.
3. **Contain, without destroying evidence:**
   - **A person's account:** remove them from the practice in the app (access ends at once), then
     disable the Cognito account and sign them out everywhere (`AdminUserGlobalSignOut`).
   - **Leaked AWS credentials:** deactivate them in IAM Identity Center, revoke active sessions, and
     rotate any secret that role could read.
   - **Leaked database or storage secret:** rotate it in Secrets Manager and restart the API.
   - **An attack from outside:** block it in the web firewall. If patient data is being taken right
     now and cannot be stopped another way, put the site into maintenance (scale the API to zero)
     and record why.
4. **Preserve evidence** before anything is cleaned up or rebuilt:
   - take a manual database snapshot;
   - keep CloudTrail, load balancer, CloudFront, web firewall and API logs. They are in the
     security-logs account, which the application accounts cannot delete; confirm they are intact;
   - export the relevant `access_log` and `audit_log` rows (queries below), inside the production
     account only.
5. **Do not** delete accounts, logs or data, wipe machines, or contact the suspected person, before
   the technical lead and the lawyer agree.

## The first day

1. **Find out what happened:**
   - which practices and which patients;
   - what kinds of data (identity details, clinical records, scans, consent);
   - from when to when;
   - whether the data was only seen, or also copied or changed.
2. **Tell the lawyer at once,** with the timeline. The lawyer decides the notifications. The author's
   understanding, **lawyer to confirm**:
   - **DPDP Rules 2025:** the Data Fiduciary informs the Data Protection Board of India and each
     affected person "without delay". The Board also gets a detailed report within 72 hours of
     becoming aware (or longer if the Board allows).
   - **CERT-In directions (April 2022):** certain cyber security incidents must be reported to
     CERT-In within 6 hours of noticing them.
   - **Who the Data Fiduciary is matters:** each practice may be the Data Fiduciary for its patients,
     with the platform acting as their Data Processor. If so, the practices must notify, and the
     platform must inform them immediately and help. The data-sharing agreement should say this
     (HANDOFF open item 4).
3. **Tell the affected practices** promptly, in plain words: what happened, what data, what has been
   done, what they need to do, and who to call.
4. **Notify patients** as the lawyer directs. The template below covers what the Rules are believed to
   require. In Marathi as well as English where patients read Marathi.
5. **Fix the cause**, test the fix, and deploy it through the normal process (no console changes).

## Useful queries (production account only; run as the migration role)

Who viewed a patient's records:

```sql
select a.at, s.display_name, a.kind, a.object_id
  from access_log a
  left join practice_staff s on s.org_id = a.org_id and s.user_id = a.user_id
 where a.org_id = '<practice id>' and a.patient_id = '<patient id>'
 order by a.at;
```

Everything one person did in a period, views and changes:

```sql
select 'view' as what, at, kind as detail, patient_id from access_log
 where user_id = '<user id>' and at between '<from>' and '<to>'
union all
select 'change', at, table_name || ' ' || action, row_id from audit_log
 where user_id = '<user id>' and at between '<from>' and '<to>'
 order by at;
```

How many patients' identity details one person opened:

```sql
select count(distinct patient_id) from access_log
 where user_id = '<user id>' and kind = 'identity' and at between '<from>' and '<to>';
```

## Message templates (the lawyer approves the final wording)

**To a practice**

> Subject: Security incident affecting your practice's records
>
> On [date] at [time] we found [plain description]. It affected [number] of your patients'
> [kinds of data] between [from] and [to]. We have [what was done]. You may need to [actions].
> We will update you by [time]. Contact: [name, phone].

**To an affected patient** (from the Data Fiduciary, as the lawyer directs)

> What happened: [description, and when]. Which of your information: [kinds]. What it could mean
> for you: [likely consequences]. What we have done: [steps]. What you can do: [steps]. Who to
> contact: [name, phone, email].

## After the incident

Within two weeks, a short written review: timeline, cause, what worked, what did not, and changes
(each a tracked task). Update this runbook and the threat model. Keep the record with the security
documents.

## Practise

Run a 45-minute tabletop exercise before go-live and every six months. Example: "a data entry
operator's laptop was stolen while signed in". Time how long the first hour's steps take.
