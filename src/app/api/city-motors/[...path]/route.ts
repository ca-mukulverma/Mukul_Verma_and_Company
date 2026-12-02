import { handleCityMotors } from "@/lib/city-motors/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// City Motors (Admin), and its Tally PC's connector. docs/CITY_MOTORS.md
type Params = { params: Promise<{ path: string[] }> };

export async function GET(request: Request, { params }: Params) {
  return handleCityMotors(request, (await params).path);
}

export async function POST(request: Request, { params }: Params) {
  return handleCityMotors(request, (await params).path);
}
