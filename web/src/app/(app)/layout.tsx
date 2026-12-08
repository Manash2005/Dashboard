import { Workspace } from "@/components/Workspace";

// Every signed-in page shares one workspace load and one shell, so moving
// between pages does not reload the membership or replay the sidebar entrance.
export default function SignedInLayout({ children }: { children: React.ReactNode }) {
  return <Workspace>{children}</Workspace>;
}
