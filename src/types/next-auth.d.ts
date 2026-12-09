import { UserRole } from "@prisma/client"
import NextAuth, { DefaultSession } from "next-auth"

declare module "next-auth" {
  interface User {
    id: string
    role: UserRole;
    avatar: string | null
    canApproveBilling?: boolean 
    canFollowUpTasks?: boolean
    canViewDebtors?: boolean
    canUseSgDesk?: boolean
    // Accounts desks Admin allotted (docs/ACCOUNTS.md): { gudakesa: "staff" | "reviewer" }
    accountsDesks?: Record<string, string> | null
    roleVersion: number
    sessionVersion: number
  }

  interface Session {
    user: {
      id: string
      role: UserRole
      avatar: string | null
      roleVersion: number
      // Admins, and partners switched on to follow up tasks (docs/TASKS.md)
      canFollowUpTasks?: boolean
      // Admins, and partners switched on to see Debtors (docs/TALLY_DEBTORS.md)
      canViewDebtors?: boolean
      // Staff allotted SG Desk by Admin (docs/SG_DESK.md); Admins always
      canUseSgDesk?: boolean
      // Accounts desks allotted: { gudakesa: "staff" | "reviewer" } (docs/ACCOUNTS.md)
      accountsDesks?: Record<string, string> | null
    } & DefaultSession["user"]
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    id: string
    role: UserRole
    avatar: string | null
    roleVersion: number
    // The user's sessionVersion at sign-in; raised by a password change (lib/session-version.ts)
    sessionVersion?: number
    checkedAt?: number
    blocked?: boolean
    roleChanged?: boolean
    signedOutEverywhere?: boolean
  }
}