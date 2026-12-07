import { BreadcrumbItem, BreadcrumbList, BreadcrumbPage } from "@/components/ui/breadcrumb";

/** A breadcrumb of the one page outside a patient that `title` names. */
export function PageBreadcrumb({ title }: { title: string }) {
  return (
    <>
      <h1 className="sr-only">{title}</h1>
      <BreadcrumbList>
        <BreadcrumbItem>
          <BreadcrumbPage>{title}</BreadcrumbPage>
        </BreadcrumbItem>
      </BreadcrumbList>
    </>
  );
}
