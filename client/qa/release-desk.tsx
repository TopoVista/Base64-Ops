import {createRoot} from "react-dom/client";
import {MemoryRouter} from "react-router-dom";
import ReleaseDesk from "../src/pages/release-desk";
import "../src/index.css";
createRoot(document.getElementById("root")!).render(<MemoryRouter><ReleaseDesk/></MemoryRouter>);
