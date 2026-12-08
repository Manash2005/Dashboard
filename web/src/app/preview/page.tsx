import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Preview } from "./Preview";

// Design preview with made-up figures and no sign-in. Development only.
export default function Page() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense>
      <Preview />
    </Suspense>
  );
}
