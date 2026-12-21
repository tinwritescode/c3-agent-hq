import { cn } from 'cn';
import * as React from 'react';

import { type FieldFrameProps, fieldVariants } from '#lib/field';

function Input({
  className,
  type,
  frame,
  ...props
}: React.ComponentProps<'input'> & FieldFrameProps) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(fieldVariants({ frame }), 'h-10 min-w-0 py-1', className)}
      {...props}
    />
  );
}

export { Input };
