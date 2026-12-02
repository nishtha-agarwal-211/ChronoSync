import TimelineDag from "@/components/TimelineDag";
import timelineData from "@/mocks/timeline.json";
import { TimelineResponse } from "@/types/timeline";

export default function Home() {
  const initialTimeline = timelineData as TimelineResponse;

  return (
    <main style={{ width: "100vw", height: "100vh", margin: 0, padding: 0 }}>
      <TimelineDag initialTimeline={initialTimeline} timeline={initialTimeline} />
    </main>
  );
}
