import type { ReactNode } from "react";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { Text } from "../../../../shared/ui/Text";

/** Provider setup instructions collapsed inside a disclosure row. */
export function SetupSteps({
  title,
  steps,
  children,
}: {
  title: string;
  steps: readonly ReactNode[];
  /** Extra content below the steps, such as a copy action. */
  children?: ReactNode;
}) {
  return (
    <Disclosure variant="row" textSize="secondary" summary={title}>
      <Text as="ol" className="integration-steps">
        {steps.map((step, index) => (
          <li key={index}>{step}</li>
        ))}
      </Text>
      {children}
    </Disclosure>
  );
}
