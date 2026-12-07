// Adapted from shadcn/ui base-nova. See THIRD_PARTY.md and shadcn-LICENSE.md.
import { Checkbox as Primitive } from '@base-ui/react/checkbox';
export function Checkbox(props: Primitive.Root.Props) {
  return (
    <Primitive.Root data-slot="checkbox" {...props}>
      <Primitive.Indicator data-slot="checkbox-indicator">
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <path d="m5 12 4 4L19 6" />
        </svg>
      </Primitive.Indicator>
    </Primitive.Root>
  );
}
