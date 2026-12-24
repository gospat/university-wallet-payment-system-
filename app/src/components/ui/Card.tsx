import React from 'react';
import { cn } from '../../lib/cn';

export const Card = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement> & { padded?: boolean }
>(({ className, padded = false, ...rest }, ref) => (
  <div
    ref={ref}
    className={cn(
      'rounded-card border border-line-200 bg-surface shadow-card',
      padded && 'p-5',
      className,
    )}
    {...rest}
  />
));
Card.displayName = 'Card';

export const CardHeader: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({
  className,
  ...rest
}) => (
  <div
    className={cn(
      'flex items-center justify-between gap-3 border-b border-line-100 px-5 py-3.5',
      className,
    )}
    {...rest}
  />
);

export const CardTitle: React.FC<React.HTMLAttributes<HTMLHeadingElement>> = ({
  className,
  ...rest
}) => (
  <h3 className={cn('text-card-title text-ink-900', className)} {...rest} />
);

export const CardBody: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({
  className,
  ...rest
}) => <div className={cn('p-5', className)} {...rest} />;

export const CardFooter: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({
  className,
  ...rest
}) => (
  <div
    className={cn(
      'flex items-center justify-end gap-3 border-t border-line-100 px-5 py-3.5',
      className,
    )}
    {...rest}
  />
);
