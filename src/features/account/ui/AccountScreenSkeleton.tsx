import { t, useLocale } from "../../../shared/i18n";
import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { Surface } from "../../../shared/ui/Surface";
import styles from "./account.module.css";

/**
 * First-load placeholder of the signed-in account center: the identity card (picture, name,
 * e-mail, sign out), the tab strip and the first tab's framed groups, in the loaded screen's
 * own layout so the account replaces it in place. One labelled busy status; the shapes are
 * decorative and wait out the shared loading delay.
 */
export function AccountScreenSkeleton() {
  useLocale();
  return (
    <div className={styles.screen}>
      <Skeleton
        label={t("Loading account…")}
        placeholder={
          <div className={styles.screen} aria-hidden="true">
            <Surface variant="card" padding="md">
              <div className={styles.identityCard}>
                <SkeletonBar shape="pill" width="var(--ui-space-8)" height="var(--ui-space-8)" />
                <div className={styles.identity}>
                  <SkeletonBar width="40%" height="0.875rem" />
                  <SkeletonBar width="55%" height="0.625rem" />
                </div>
                <SkeletonBar width="5rem" height="var(--ui-control-height-compact)" />
              </div>
            </Surface>
            <div className={styles.layout}>
              <div className={styles.nav}>
                <div className={styles.actions}>
                  {[4.5, 5.5, 6.5, 6, 4].map((width, index) => (
                    <SkeletonBar
                      key={index}
                      width={`${width}rem`}
                      height="var(--ui-control-height-compact)"
                    />
                  ))}
                </div>
              </div>
              <div className={styles.panel}>
                <SkeletonList
                  groups={3}
                  rows={7}
                  heading
                  framed
                  lines={2}
                  trailing="control"
                  density="comfortable"
                />
              </div>
            </div>
          </div>
        }
      />
    </div>
  );
}
