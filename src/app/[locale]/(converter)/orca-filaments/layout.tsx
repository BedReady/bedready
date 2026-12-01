import RouteMessages from "@/components/RouteMessages";

// The filament pages' client component (OrcaFilaments) reads the "orca" namespace; the site layout no
// longer sends every page's strings to every page (client-messages.ts).
export default function OrcaFilamentsLayout({ children }: { children: React.ReactNode }) {
  return <RouteMessages namespaces={["orca"]}>{children}</RouteMessages>;
}
