import { motion } from "framer-motion"; /* bad */
import gsap from "gsap"; /* bad */
import { morphTo } from "morphicons"; /* bad */

export function Panel(element: HTMLElement) {
  requestAnimationFrame(() => {}); /* bad */
  element.animate([{ height: "0px" }, { height: "100px" }], 200); /* bad */ /* bad */
  element.animate({ marginTop: ["0px", "8px"] }, 200); /* bad */
  morphTo(element, { stiffness: 300 }); /* bad */
  const style = { transition: "height 200ms ease" }; /* bad */
  return <div className="transition-all duration-200" style={style} />; /* bad */
}

export const unused = [motion, gsap];
