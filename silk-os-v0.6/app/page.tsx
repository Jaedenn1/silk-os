import CalendarNavBridge from "./calendar-nav-bridge";
import HomeTodayNeedsBridge from "./home-today-needs-bridge";
import InspirationScreensaver from "./inspiration-screensaver";
import HomeCommandBridge from "./home-command-bridge";
import MomentumBridge from "./momentum-bridge";
import ProactiveSilk from "./proactive-silk";
import SilkOS from "./silk-os";

export default function Home() {
  return (
    <>
      <CalendarNavBridge />
      <HomeCommandBridge />
      <HomeTodayNeedsBridge />
      <MomentumBridge />
      <ProactiveSilk />
      <InspirationScreensaver />
      <SilkOS />
    </>
  );
}
