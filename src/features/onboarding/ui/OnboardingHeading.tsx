import { Heading } from "../../../shared/ui/Heading";

/** The stepper supplies the visible name. Keep heading navigation in the step body. */
export function OnboardingHeading({ title }: { title: string }) {
  return (
    <Heading className="sr-only" size="page" level={3}>
      {title}
    </Heading>
  );
}
