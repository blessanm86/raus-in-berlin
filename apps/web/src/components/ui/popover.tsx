// Adapted from shadcn/ui base-nova. See THIRD_PARTY.md and shadcn-LICENSE.md.
import './overlays.css';
import { Popover as Primitive } from '@base-ui/react/popover';

export const Popover = Primitive.Root;
export const PopoverTrigger = Primitive.Trigger;
export const PopoverTitle = Primitive.Title;
export const PopoverDescription = Primitive.Description;
export const PopoverClose = Primitive.Close;
export function PopoverContent({
  container,
  children,
  positionerProps,
  ...props
}: Primitive.Popup.Props & {
  container: HTMLElement | null;
  positionerProps?: Omit<Primitive.Positioner.Props, 'children'>;
}) {
  return (
    <Primitive.Portal container={container}>
      <Primitive.Positioner
        align="start"
        side="bottom"
        sideOffset={8}
        className="ui-popover-positioner"
        {...positionerProps}
      >
        <Primitive.Popup data-slot="popover-content" {...props}>
          {children}
        </Primitive.Popup>
      </Primitive.Positioner>
    </Primitive.Portal>
  );
}
