import { cn } from "@/lib/utils";

function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      className={cn(
        "animate-pulse rounded-lg motion-reduce:animate-none bg-foreground/8",
        className,
      )}
      {...props}
    />
  );
}

export { Skeleton };
