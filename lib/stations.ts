/** A station with a live board: NDLS or one of the stations in service (public.board_stations). */
export type BoardStation = {
  code: string;
  name_en: string;
  name_hi: string | null;
  zone_division: string;
  local_codes: string[];
};

/** Query parameter that opens the board for a station: /?st=ANVT. */
export const STATION_PARAM = "st";
/** This device's last chosen station on the live board. */
export const BOARD_STATION_KEY = "board-station";

export const isNdls = (code: string | null | undefined) => code === "NDLS";
export const stationLabel = (s: Pick<BoardStation, "code" | "name_en">) => `${s.code} · ${s.name_en}`;
