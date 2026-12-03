import RouteMessages from "@/components/RouteMessages";

// The filament pages' client component (OrcaFilaments) reads the "orca" namespace; the site layout no
// longer sends every page's strings to every page (client-messages.ts).
export default async function OrcaFilamentsLayout({ children, params }: { children: React.ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  return <RouteMessages namespaces={["orca"]} locale={locale}>{children}</RouteMessages>;
}
