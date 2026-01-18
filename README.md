# GravityEmail - Intelligent Email Assistant

This document provides detailed information about the GravityEmail processing system, including the Gmail API integration, database setup, and new interactive features.

## Table of Contents

1.  [Project Overview](#project-overview)
2.  [Core Features](#core-features)
3.  [Tech Stack](#tech-stack)
4.  [Getting Started](#getting-started)
5.  [Project Structure](#project-structure)
6.  [API Endpoints](#api-endpoints)
7.  [Background Processing](#background-processing)
8.  [Troubleshooting](#troubleshooting)
9.  [Security Considerations](#security-considerations)

## Project Overview

GravityEmail is a Next.js application that integrates with Gmail to fetch, process, and display emails in a modern dashboard interface. The system uses OAuth 2.0 for secure authentication, stores email data in a PostgreSQL database, and provides a responsive UI for viewing and managing your inbox more efficiently.

## Core Features

-   **Secure OAuth 2.0 Authentication**: Securely connect your Google account using NextAuth.js.
-   **Automated Email Sync**: Intelligently fetches new emails since the last sync time.
-   **Attachment Handling**: Automatically processes email attachments and stores them in a dedicated "GravityEmail Attachments" folder on your Google Drive for easy access.
-   **Interactive Dashboard**: A clean, user-friendly interface for viewing, searching, and managing emails.
-   **Mark as Read**: Mark emails as read directly from the dashboard, with changes reflected in Gmail.
-   **Trash Functionality**: Move emails to the trash in Gmail directly from the dashboard.
-   **Thread Organization**: Groups emails by conversation thread for a clear, organized view.

## Tech Stack

-   **Frontend**: Next.js 15 with React 19 and Tailwind CSS
-   **Backend**: Next.js API Routes (Node.js)
-   **Database**: PostgreSQL with Prisma ORM
-   **Authentication**: NextAuth.js (v4) with Google Provider
-   **Scheduling**: `node-cron` for background tasks

## Getting Started

Follow these steps to set up and run the project locally.

### 1. Prerequisites

-   Node.js (v18.18 or higher)
-   PostgreSQL installed and running on your local machine.

### 2. Database & User Setup

You need to create a dedicated user and database in PostgreSQL.

```sql
-- Run these commands using the psql shell
CREATE USER your_db_user WITH PASSWORD 'your_strong_password';
CREATE DATABASE gravityemail_db;
GRANT ALL PRIVILEGES ON DATABASE gravityemail_db TO your_db_user;
```

### 3. Google Cloud Console Setup

The application requires Google API credentials to access Gmail and Google Drive.

1.  Go to the [Google Cloud Console](https://console.cloud.google.com/).
2.  Create a new project.
3.  Go to **APIs & Services > Library** and enable the **Gmail API** and **Google Drive API**.
4.  Go to **APIs & Services > OAuth consent screen**. Configure it for **External** users and add your own Google account as a **Test User**.
5.  Add the following **scopes**:
    -   `.../auth/userinfo.email`
    -   `.../auth/userinfo.profile`
    -   `.../auth/gmail.readonly`
    -   `.../auth/gmail.modify`
    -   `.../auth/drive.file`
6.  Go to **Credentials > Create Credentials > OAuth client ID**.
7.  Select **Web application** and add the following **Authorized redirect URI**: `http://localhost:3000/api/auth/callback/google`.
8.  Copy the generated **Client ID** and **Client Secret**.

### 4. Environment Variables

Create a `.env` file in the root of the project and add the following, replacing the placeholder values:

```env
# Database Connection
DATABASE_URL="postgresql://your_db_user:your_strong_password@localhost:5432/gravityemail_db?schema=public"

# NextAuth.js Configuration
NEXTAUTH_SECRET="generate-a-random-string-for-this"
NEXTAUTH_URL="http://localhost:3000"

# Google OAuth Credentials
GOOGLE_CLIENT_ID="paste_your_client_id_here"
GOOGLE_CLIENT_SECRET="paste_your_client_secret_here"
```

### 5. Installation and Migration

1.  **Install dependencies:**
    ```
    npm install --legacy-peer-deps
    ```

2.  **Run the initial database migration:** This will create all the necessary tables based on `prisma/schema.prisma`.
    ```
    npx prisma migrate dev --name init
    ```

3.  **Start the development server:**
    ```
    npx next dev
    ```

Your application should now be running at `http://localhost:3000`.

## Project Structure

-   `src/app/api/`: Contains all backend API routes.
-   `src/app/dashboard/`: The main user dashboard page.
-   `src/lib/`: Shared utility files, including the Prisma client instance.
-   `src/scripts/`: Standalone Node.js scripts for background tasks.
-   `prisma/`: Contains your database schema and migration history.

## API Endpoints

-   `GET /api/emails`: Fetches new emails from Gmail, syncs them to the database, and returns the full list of stored emails for the user.
-   `PATCH /api/emails`: Marks a specific email as read. Expects `{ "messageId": "..." }`.
-   `DELETE /api/emails`: Moves a specific email to the trash. Expects `{ "messageId": "..." }`.

## Background Processing

The `src/scripts/` directory contains scripts for running tasks outside the web server, such as a cron job for periodic email fetching.

To run a sync for a specific user via the command line:

```
node src/scripts/fetchGmailEmails.js <USER_ID>
```

## Troubleshooting

-   **`Client network socket disconnected...` Error:** This can happen on some local setups. The project includes a fix that forces IPv4 for Google API requests, which should resolve it. If it persists, ensure your network connection is stable.
-   **Authentication Errors (`invalid_grant`):** This usually means your Google token has expired or been revoked. Signing out and signing back into the application will fix this by generating a new token.
-   **Database Connection Issues:** Ensure your PostgreSQL server is running and that the `DATABASE_URL` in your `.env` file is correct.

## Security Considerations

1.  **Environment Variables**: All sensitive keys and connection strings are stored in a `.env` file, which should **not** be committed to version control.
2.  **API Scopes**: The application requests only the Google API permissions it absolutely needs to function.
3.  **Database Security**: Use a strong, unique password for your database user.
