import { createFileRoute } from "@tanstack/react-router";
import { pageMeta } from "@/lib/seo";
import { useQuery } from "@tanstack/react-query";
import { Layers } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { SetCard } from "@/components/site/SetCard";
import { getProductSets } from "@/lib/setStore";

export const Route = createFileRoute("/sets")({
  head: () =>
    pageMeta({
      title: "Sets — BillieGrace Closet",
      description: "Matching BillieGrace Closet sets at a bundle price. Delivered across Cambodia.",
      path: "/sets",
    }),
  component: SetsPage,
});

function SetsPage() {
  const { data, isLoading } = useQuery({
    queryKey: ["sets"],
    queryFn: () => getProductSets(),
  });

  return (
    <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6">
      <div className="mb-8">
        <h1 className="text-3xl font-semibold tracking-tight">Sets</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Pieces styled together — buy the full look and save.
        </p>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-2 gap-6 sm:grid-cols-3 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="aspect-[3/4] rounded-2xl" />
          ))}
        </div>
      ) : !data || data.length === 0 ? (
        <div className="flex flex-col items-center gap-4 rounded-2xl border bg-card p-16 text-center text-muted-foreground">
          <Layers className="h-12 w-12 opacity-40" />
          <p className="text-lg font-medium">No sets yet</p>
          <p className="text-sm">Check back soon for styled sets.</p>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-6 sm:grid-cols-3 lg:grid-cols-4">
          {data.map((set) => (
            <SetCard key={set.id} set={set} />
          ))}
        </div>
      )}
    </div>
  );
}
