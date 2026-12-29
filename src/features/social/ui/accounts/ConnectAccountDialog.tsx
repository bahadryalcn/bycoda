import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { Modal } from "../../../../shared/ui/Modal";
import type { HostProject } from "../../../connections/public/protocol";
import type { SocialAccount, SocialPlatform } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import type { SocialScreenProps } from "../shell/screens";
import { ConnectSignIn } from "./ConnectSignIn";
import { newAccountName } from "./connectOptions";
import { EmailAccountDialog } from "./EmailAccountDialog";
import { ProviderGrid } from "./ProviderGrid";
import { SignupAccountDialog } from "./SignupAccountDialog";
import { useOauthAvailability } from "./useOauthAvailability";
import "./accounts.css";

export type ConnectAccountDialogProps = {
  client: SocialClient;
  /** Every account of this computer, so an unfinished one is used again and names stay distinct. */
  accounts: readonly SocialAccount[];
  projects: HostProject[];
  initialProjectId?: string;
  onClose(): void;
  /** An account was added or signed in: the list behind the dialog is out of date. */
  onChanged(): void;
  /** A new platform account exists after signup; the screen opens it and starts its sign-in. */
  onSignIn(accountId: string): void;
  onEmailCreated(): void;
  onNavigate: SocialScreenProps["onNavigate"];
};

type Step =
  | { id: "platform"; again?: true }
  | { id: "sign-in"; platform: SocialPlatform }
  | { id: "email" }
  | { id: "signup"; platform: SocialPlatform; accountType: string; projectIds: string[] };

/** Adds an account: choose the platform, then sign in. Both happen here, start to finish. */
export function ConnectAccountDialog({
  client,
  accounts,
  projects,
  initialProjectId,
  onClose,
  onChanged,
  onSignIn,
  onEmailCreated,
  onNavigate,
}: ConnectAccountDialogProps) {
  const [step, setStep] = useState<Step>({ id: "platform" });
  const back = () => setStep({ id: "platform", again: true });
  // Read while the platform is chosen, so the next step opens on a way in that works here.
  useOauthAvailability(client);
  switch (step.id) {
    case "platform":
      return (
        <Modal
          title={t("Connect account")}
          onClose={onClose}
          size="md"
          // The dialog stays open between its steps, so going back does not fade in again.
          motion={step.again ? "none" : undefined}
        >
          <ProviderGrid
            onChoose={(choice) =>
              setStep(choice === "email" ? { id: "email" } : { id: "sign-in", platform: choice })
            }
          />
        </Modal>
      );
    case "email":
      return (
        <EmailAccountDialog
          client={client}
          onBack={back}
          onClose={onClose}
          onSaved={onEmailCreated}
        />
      );
    case "signup":
      return (
        <SignupAccountDialog
          client={client}
          platform={step.platform}
          accountType={step.accountType}
          initialName={newAccountName(step.platform, accounts)}
          projectIds={step.projectIds}
          onClose={onClose}
          onCreated={onSignIn}
        />
      );
    case "sign-in":
      return (
        <ConnectSignIn
          client={client}
          platform={step.platform}
          accounts={accounts}
          projects={projects}
          initialProjectId={initialProjectId}
          onBack={back}
          onClose={onClose}
          onChanged={onChanged}
          onSignup={(accountType, projectIds) =>
            setStep({ id: "signup", platform: step.platform, accountType, projectIds })
          }
          onNavigate={onNavigate}
        />
      );
  }
}
