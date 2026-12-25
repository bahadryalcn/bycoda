import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { Text } from "../../../shared/ui/Text";
import { pairingRequestProblem, type AddProblem } from "../model/pairingProblem";

type Request = {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  pendingLabel: string;
  option?: {
    label: string;
    description?: string;
    defaultChecked: boolean;
  };
  onConfirm: (optionChecked: boolean) => Promise<unknown>;
  /** The question answers itself with a no then: the device stopped waiting. */
  endsAt?: number;
};
type Live = { id: number; request: Request; resolve: (approved: boolean) => void };

/** Phone consent keeps its async operation and retry state inside the shared modal owner. */
export function usePhoneApprovalRequest() {
  const [live, setLive] = useState<Live | null>(null);
  const current = useRef<Live | null>(null);
  const sequence = useRef(0);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- settles the pending confirm promise held until unmount
  useEffect(
    () => () => {
      current.current?.resolve(false);
      current.current = null;
    },
    [],
  );
  const settle = (value: boolean) => {
    const active = current.current;
    current.current = null;
    setLive(null);
    active?.resolve(value);
  };
  return {
    confirm: (request: Request) =>
      new Promise<boolean>((resolve) => {
        current.current?.resolve(false);
        const next = { id: ++sequence.current, request, resolve };
        current.current = next;
        setLive(next);
      }),
    dialog: live ? (
      <PhoneApprovalDialog
        key={live.id}
        request={live.request}
        current={() => current.current === live}
        onSettle={settle}
      />
    ) : null,
  };
}

function PhoneApprovalDialog({
  request,
  current,
  onSettle,
}: {
  request: Request;
  current: () => boolean;
  onSettle: (value: boolean) => void;
}) {
  const t = useT();
  const [pending, setPending] = useState(false);
  const [checked, setChecked] = useState(request.option?.defaultChecked ?? false);
  const [error, setError] = useState<AddProblem | null>(null);
  const inFlight = useRef(false);
  const { endsAt } = request;
  const failed = error !== null;
  const expire = useEffectEvent(() => {
    if (!inFlight.current && current()) onSettle(false);
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Closes the question when the request it asks about ends, so the next one can be shown; a failure stays until the owner has read it.
  useEffect(() => {
    if (endsAt === undefined || pending || failed) return;
    const timer = setTimeout(expire, Math.max(0, endsAt - Date.now()));
    return () => clearTimeout(timer);
  }, [endsAt, pending, failed]);
  const allow = async () => {
    if (inFlight.current || !current()) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      await request.onConfirm(checked);
      if (current()) onSettle(true);
    } catch (cause) {
      if (current()) {
        inFlight.current = false;
        setError(pairingRequestProblem(cause));
        setPending(false);
      }
    }
  };
  return (
    <Modal
      size="sm"
      title={request.title}
      onClose={() => {
        if (!inFlight.current) onSettle(false);
      }}
      footer={
        <ModalActions>
          <Button
            stableWidth
            type="button"
            variant="ghost"
            disabled={pending}
            disabledReason={pending ? t("Wait for the current action to finish.") : undefined}
            onClick={() => onSettle(false)}
          >
            {request.cancelLabel}
          </Button>
          <Button
            stableWidth
            type="button"
            variant="primary"
            loading={pending}
            disabled={pending}
            onClick={() => void allow()}
          >
            {pending ? request.pendingLabel : request.confirmLabel}
          </Button>
        </ModalActions>
      }
    >
      <Text as="p" wrap="anywhere">
        {request.message}
      </Text>
      {request.option ? (
        <Checkbox
          className="mt-3"
          label={request.option.label}
          description={request.option.description}
          checked={checked}
          disabled={pending}
          onChange={(event) => setChecked(event.target.checked)}
        />
      ) : null}
      {error ? (
        <ErrorNotice
          variant="banner"
          className="mt-3"
          message={error.title}
          detail={error.details}
        />
      ) : null}
    </Modal>
  );
}
