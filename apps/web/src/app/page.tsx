import TimelineDag from "@/components/TimelineDag";
import timelineData from "@/mocks/timeline.json";
import { TimelineResponse } from "@/types/timeline";

export default function Home() {
  const initialTimeline = timelineData as TimelineResponse;

  return (
    <main className="cs-app-shell">
      <TimelineDag initialTimeline={initialTimeline} timeline={initialTimeline} />
    </main>
  );
}
