import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import bcrypt from "bcryptjs";
import { authOptions } from "@/lib/auth";
import { keepThisDeviceSignedIn } from "@/lib/session-version";

export async function POST(req: NextRequest) {
    try {
        const session = await getServerSession(authOptions);
        
        // Check authentication
        if (!session || !session.user?.email) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        // Get request data
        const { currentPassword, newPassword, userId } = await req.json();
        
        // Admin can reset any user's password, regular users can only reset their own
        const targetUserId = session.user.role === "ADMIN" && userId ? userId : session.user.id;
        
        // Get the user
        const user = await prisma.user.findUnique({
            where: { id: targetUserId },
        });

        if (!user) {
            return NextResponse.json({ error: "User not found" }, { status: 404 });
        }

        // If not an admin resetting someone else's password, verify current password
        if (!userId || session.user.id === targetUserId) {
            // Check if currentPassword is provided when required
            if (!currentPassword) {
                return NextResponse.json(
                    { error: "Current password is required" },
                    { status: 400 }
                );
            }
            
            // Make sure user.password is not null before comparing
            if (!user.password) {
                return NextResponse.json(
                    { error: "User has no password set" },
                    { status: 400 }
                );
            }

            const passwordMatches = await bcrypt.compare(currentPassword, user.password);
            if (!passwordMatches) {
                return NextResponse.json(
                    { error: "Current password is incorrect" },
                    { status: 400 }
                );
            }
        }

        // Hash the new password
        const hashedPassword = await bcrypt.hash(newPassword, 10);

        // Update the user's password, and log out every device signed in with the old one
        const updated = await prisma.user.update({
            where: { id: targetUserId },
            data: {
                password: hashedPassword,
                // Clear any reset tokens
                passwordResetToken: null,
                passwordResetTokenExpiry: null,
                sessionVersion: { increment: 1 },
            },
            select: { sessionVersion: true },
        });

        const response = NextResponse.json(
            { message: "Password updated successfully" },
            { status: 200 }
        );

        // Changed their own password: this device stays signed in, the others are logged out.
        // An admin resetting someone else's password logs out all of that user's devices.
        if (targetUserId === session.user.id) {
            return keepThisDeviceSignedIn(req, response, updated.sessionVersion);
        }
        return response;
    } catch (error) {
        console.error("Error in reset password endpoint:", error);
        return NextResponse.json(
            { error: "An error occurred while processing your request" },
            { status: 500 }
        );
    }
}