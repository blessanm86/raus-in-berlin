import { useState, type ComponentPropsWithRef } from 'react';

/** Text fields match :focus-visible after clicks too; quiet only direct pointer focus. */
export function SearchInput(props: Omit<ComponentPropsWithRef<'input'>, 'type'>) {
  const [pointerFocus, setPointerFocus] = useState(false);
  return (
    <input
      {...props}
      type="search"
      data-pointer-focus={pointerFocus ? '' : undefined}
      onPointerDown={(event) => {
        setPointerFocus(true);
        props.onPointerDown?.(event);
      }}
      onBlur={(event) => {
        setPointerFocus(false);
        props.onBlur?.(event);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Tab') setPointerFocus(false);
        props.onKeyDown?.(event);
      }}
    />
  );
}
