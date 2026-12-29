import type { HostStore } from "../../store";
import type { SocialAudienceStore } from "./social-audience-store";
import { reconcileLegacyJobs, recoverReservations } from "./outreach-recovery";

const schema = "schema.social-rule-versions";

/** Anchor enabled legacy collection at first startup, never at each restart. */
export async function migrateRuleVersions(
  host: HostStore,
  store: SocialAudienceStore,
  now: number,
) {
  await store.transaction(async () => {
    await host.db
      .prepare(`UPDATE social_records SET value=json_set(value,'$.version',0)
   WHERE kind IN ('rule','capture-rule','sequence') AND json_extract(value,'$.version') IS NULL`)
      .run();
    await host.db
      .prepare(`UPDATE social_records SET value=json_set(value,'$.activatedAt',?)
   WHERE ((kind IN ('rule','capture-rule') AND json_extract(value,'$.enabled')=1)
     OR (kind='sequence' AND json_extract(value,'$.status')='active'))
     AND json_extract(value,'$.activatedAt') IS NULL`)
      .run(now);
    await host.db.exec(
      "CREATE INDEX IF NOT EXISTS social_enrollments_job ON social_enrollments(json_extract(value,'$.lastJobId'))",
    );
    await host.db.exec(`CREATE INDEX IF NOT EXISTS social_unbound_outreach ON social_jobs(status)
      WHERE json_extract(value,'$.provider')='sequence' AND json_extract(value,'$.outreach') IS NULL
      AND json_extract(value,'$.outreachReconciled') IS NULL`);
    await reconcileLegacyJobs(host, store, now);
    await recoverReservations(host, store, now);
    const legacy = await host.db
      .prepare(
        `SELECT DISTINCT e.sequence_id FROM social_enrollments e JOIN social_records s ON s.kind='sequence' AND s.id=e.sequence_id
         WHERE e.status='failed' AND json_extract(e.value,'$.reviewId') IS NOT NULL
         AND (json_extract(e.value,'$.reviewVersion') IS NOT COALESCE(json_extract(s.value,'$.version'),0)
           OR json_extract(e.value,'$.reviewState') IS NULL OR (json_extract(e.value,'$.reviewState') != 'missing' AND json_extract(e.value,'$.reviewStepId') IS NULL))`,
      )
      .all();
    for (const row of legacy) {
      const series = await store.getRecord("sequence", String(row.sequence_id));
      if (series) await store.refreshHolds(series);
    }
    // Closing or erasing an enrollment and cancelling its unstarted job must commit together.
    for (const event of ["DELETE", "UPDATE OF status"]) {
      const deletion = event === "DELETE";
      await host.db
        .exec(`CREATE TRIGGER IF NOT EXISTS social_stop_outreach_${deletion ? "delete" : "close"}
     AFTER ${event} ON social_enrollments
     WHEN json_extract(OLD.value,'$.lastJobId') IS NOT NULL ${deletion ? "" : "AND NEW.status!='active'"}
     BEGIN
      UPDATE social_jobs SET status='cancelled',value=json_set(value,'$.status','cancelled')
      WHERE id=json_extract(OLD.value,'$.lastJobId') AND status IN ('queued','review')
      AND json_extract(value,'$.outreach.enrollmentId')=OLD.id AND json_extract(value,'$.dispatchedAt') IS NULL;
     END;`);
    }
    if ((await store.getSetting(schema)) !== "1") await store.putSetting(schema, "1");
  });
}
