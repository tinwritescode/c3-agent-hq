import { cn } from 'cn';
import * as React from 'react';

import { type FieldFrameProps, fieldVariants } from '#lib/field';

function Textarea({
  className,
  frame,
  ...props
}: React.ComponentProps<'textarea'> & FieldFrameProps) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        fieldVariants({ frame }),
        'flex field-sizing-content min-h-24 py-2.5 leading-relaxed',
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
