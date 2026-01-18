import { getServerSession } from "next-auth/next";
import { google } from "googleapis";
import { OAuth2Client } from "google-auth-library";
import { PrismaClient } from "@prisma/client";
import { NextResponse } from "next/server";
import { authOptions } from "../auth/[...nextauth]/route";
import https from 'https';

// --- CRITICAL FIX: START ---
// Create a custom agent to force IPv4, which resolves the "socket disconnected" error on some Node.js/Windows setups.
const customAgent = new https.Agent({
  keepAlive: true,
  family: 4, // Force IPv4
});

// Apply this custom agent globally to all googleapis requests
google.options({
  agent: customAgent,
});
// --- CRITICAL FIX: END ---

// Initialize Prisma client
const prisma = new PrismaClient();

/**
 * Create an OAuth2 client with the given credentials
 * @param {Object} tokens - OAuth tokens (access_token, refresh_token, etc.)
 * @returns {OAuth2Client} - Authenticated OAuth2 client
 */
function createOAuth2Client(tokens) {
  const oAuth2Client = new OAuth2Client(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.NEXTAUTH_URL || "http://localhost:3000"
  );
  
  oAuth2Client.setCredentials(tokens);
  return oAuth2Client;
}

/**
 * Parse email headers to extract metadata
 * @param {Object} headers - Email headers
 * @returns {Object} - Parsed email metadata
 */
function parseEmailHeaders(headers) {
  const metadata = {
    subject: '',
    sender: '',
    recipients: [],
    ccRecipients: [],
    date: null
  };
  
  headers.forEach(header => {
    switch (header.name.toLowerCase()) {
      case 'subject':
        metadata.subject = header.value;
        break;
      case 'from':
        metadata.sender = header.value;
        break;
      case 'to':
        metadata.recipients = header.value
          .split(',')
          .map(email => email.trim());
        break;
      case 'cc':
        if (header.value && header.value.trim()) {
          metadata.ccRecipients = header.value
            .split(',')
            .map(email => email.trim())
            .filter(email => email);
        } else {
          metadata.ccRecipients = [];
        }
        break;
      case 'date':
        metadata.date = new Date(header.value);
        break;
    }
  });
  
  return metadata;
}

/**
 * Decode email body (text or HTML) and extract attachments
 * @param {Object} message - Gmail message object
 * @returns {Object} - Decoded email body (text and HTML) and attachments
 */
function decodeEmailBody(message) {
  const result = {
    text: null,
    html: null,
    attachments: []
  };
  
  if (!message.payload) return result;
  
  function processParts(parts) {
    if (!parts || !Array.isArray(parts)) return;
    
    parts.forEach(part => {
      if (part.mimeType === 'text/plain' && part.body.data) {
        result.text = Buffer.from(part.body.data, 'base64').toString('utf-8');
      } else if (part.mimeType === 'text/html' && part.body.data) {
        result.html = Buffer.from(part.body.data, 'base64').toString('utf-8');
      } 
      else if (part.filename && part.filename.length > 0) {
        result.attachments.push({
          filename: part.filename,
          mimeType: part.mimeType,
          size: part.body.size || 0,
          attachmentId: part.body.attachmentId,
          partId: part.partId || ''
        });
      }
      
      if (part.parts) {
        processParts(part.parts);
      }
    });
  }
  
  if (message.payload.parts && message.payload.parts.length > 0) {
    processParts(message.payload.parts);
  } 
  else if (message.payload.body && message.payload.body.data) {
    if (message.payload.mimeType === 'text/plain') {
      result.text = Buffer.from(message.payload.body.data, 'base64').toString('utf-8');
    } else if (message.payload.mimeType === 'text/html') {
      result.html = Buffer.from(message.payload.body.data, 'base64').toString('utf-8');
    }
  }
  
  return result;
}

/**
 * Download attachment from Gmail
 * @param {OAuth2Client} auth - Authenticated OAuth2 client
 * @param {string} messageId - Gmail message ID
 * @param {string} attachmentId - Gmail attachment ID
 * @returns {Promise<Buffer>} - Attachment data as Buffer
 */
async function downloadAttachment(auth, messageId, attachmentId) {
  try {
    const gmail = google.gmail({ version: 'v1', auth });
    
    const response = await gmail.users.messages.attachments.get({
      userId: 'me',
      messageId: messageId,
      id: attachmentId
    });
    
    if (!response.data.data) {
      throw new Error('No attachment data found');
    }
    
    return Buffer.from(response.data.data, 'base64');
  } catch (error) {
    console.error(`Error downloading attachment ${attachmentId}:`, error);
    throw error;
  }
}

/**
 * Upload file to Google Drive
 * @param {OAuth2Client} auth - Authenticated OAuth2 client
 * @param {Buffer} fileData - File data as Buffer
 * @param {string} fileName - File name
 * @param {string} mimeType - File MIME type
 * @returns {Promise<Object>} - Google Drive file object
 */
async function uploadToDrive(auth, fileData, fileName, mimeType) {
  try {
    const drive = google.drive({ version: 'v3', auth });
    
    let folderId;
    // --- REBRANDING CHANGE ---
    const folderName = 'GravityEmail Attachments';
    
    const folderResponse = await drive.files.list({
      q: `name='${folderName}' and mimeType='application/vnd.google-apps.folder' and trashed=false`,
      fields: 'files(id, name)'
    });
    
    if (folderResponse.data.files && folderResponse.data.files.length > 0) {
      folderId = folderResponse.data.files[0].id;
    } else {
      const folderMetadata = { name: folderName, mimeType: 'application/vnd.google-apps.folder' };
      const folder = await drive.files.create({ resource: folderMetadata, fields: 'id' });
      folderId = folder.data.id;
    }
    
    const { Readable } = require('stream');
    const bufferStream = new Readable();
    bufferStream.push(fileData);
    bufferStream.push(null);
    
    const fileMetadata = { name: fileName, parents: [folderId] };
    const media = { mimeType: mimeType, body: bufferStream };
    
    const file = await drive.files.create({
      resource: fileMetadata,
      media: media,
      fields: 'id, name, webViewLink'
    });
    
    console.log(`Uploaded file to Drive: ${fileName} (${file.data.id})`);
    return file.data;
  } catch (error) {
    console.error(`Error uploading file to Drive: ${fileName}`, error);
    throw error;
  }
}

/**
 * Process email attachments
 * @param {OAuth2Client} auth - Authenticated OAuth2 client
 * @param {string} messageId - Gmail message ID
 * @param {Array} attachments - Array of attachment metadata
 * @param {string} emailId - Database email ID
 * @returns {Promise<Array>} - Array of stored attachment records
 */
async function processAttachments(auth, messageId, attachments, emailId) {
  try {
    if (!attachments || attachments.length === 0) return [];
    
    const storedAttachments = [];
    for (const attachment of attachments) {
      try {
        if (!attachment.attachmentId) continue;
        
        const fileData = await downloadAttachment(auth, messageId, attachment.attachmentId);
        const driveFile = await uploadToDrive(auth, fileData, attachment.filename, attachment.mimeType);
        
        const storedAttachment = await prisma.attachment.create({
          data: {
            emailId: emailId,
            fileName: attachment.filename,
            mimeType: attachment.mimeType,
            fileSize: attachment.size,
            driveFileId: driveFile.id,
            driveLink: driveFile.webViewLink
          }
        });
        storedAttachments.push(storedAttachment);
      } catch (error) {
        console.error(`Error processing attachment ${attachment.filename}:`, error);
      }
    }
    return storedAttachments;
  } catch (error) {
    console.error(`Error processing attachments for email ${messageId}:`, error);
    return [];
  }
}

/**
 * Store email in PostgreSQL database
 * @param {Object} email - Parsed email object
 * @param {string} userId - User ID to associate with the email
 * @param {OAuth2Client} auth - Authenticated OAuth2 client for handling attachments
 * @returns {Promise<Object>} - Created email record
 */
async function storeEmailInDatabase(email, userId, auth) {
  try {
    const existingEmail = await prisma.email.findUnique({ where: { messageId: email.id } });
    if (existingEmail) {
      console.log(`Email ${email.id} already exists, skipping.`);
      return existingEmail;
    }
    
    const createdEmail = await prisma.email.create({
      data: {
        messageId: email.id,
        threadId: email.threadId,
        userId: userId,
        subject: email.subject || 'No Subject',
        sender: email.sender || 'Unknown Sender',
        recipients: email.recipients || [],
        ccRecipients: email.ccRecipients || [],
        body: email.body.text || null,
        bodyHtml: email.body.html || null,
        snippet: email.snippet || '',
        receivedAt: email.date || new Date(),
        isRead: false,
        labels: email.labels || [],
        attachmentLinks: []
      }
    });
    
    if (email.body.attachments && email.body.attachments.length > 0) {
      const storedAttachments = await processAttachments(auth, email.id, email.body.attachments, createdEmail.id);
      if (storedAttachments.length > 0) {
        const attachmentLinks = storedAttachments.map(att => att.driveLink);
        await prisma.email.update({
          where: { id: createdEmail.id },
          data: { attachmentLinks }
        });
      }
    }
    return createdEmail;
  } catch (error) {
    console.error(`Error storing email ${email.id}:`, error);
    throw error;
  }
}

/**
 * Fetch emails from Gmail
 * @param {string} userId - User ID
 * @param {Object} account - Account with tokens
 * @returns {Promise<Array>} - Array of processed emails
 */
export async function fetchEmails(userId, account) {
  try {
    const tokens = {
      access_token: account.access_token,
      refresh_token: account.refresh_token,
      expiry_date: account.expires_at ? account.expires_at * 1000 : null
    };
    
    const auth = createOAuth2Client(tokens);
    const gmail = google.gmail({ version: 'v1', auth });
    
    const user = await prisma.user.findUnique({ where: { id: userId } });
    let queryParams = {};

    if (user && user.lastEmailSync) {
      const lastSyncTimestamp = Math.floor(user.lastEmailSync.getTime() / 1000);
      queryParams = { q: `after:${lastSyncTimestamp}`, labelIds: ['INBOX'] };
    } else {
      queryParams = { labelIds: ['INBOX'] };
    }
    
    let allMessages = [];
    let pageToken = null;
    const maxEmails = 500; // Limit for a single API route sync
    
    do {
      const res = await gmail.users.messages.list({
        userId: 'me',
        ...queryParams,
        pageToken: pageToken,
        maxResults: 100
      });
      const pageMessages = res.data.messages || [];
      allMessages = [...allMessages, ...pageMessages];
      pageToken = res.data.nextPageToken;
      if (allMessages.length >= maxEmails) break;
    } while (pageToken);
    
    if (allMessages.length === 0) return [];
    
    const batchSize = 25;
    let processedEmails = [];

    for (let i = 0; i < allMessages.length; i += batchSize) {
      const batch = allMessages.slice(i, i + batchSize);
      const batchResults = await Promise.all(
        batch.map(async (message) => {
          try {
            const res = await gmail.users.messages.get({ userId: 'me', id: message.id, format: 'full' });
            return res.data;
          } catch (error) { return null; }
        })
      );
      
      for (const msg of batchResults.filter(Boolean)) {
        const metadata = parseEmailHeaders(msg.payload.headers);
        const body = decodeEmailBody(msg);
        const email = {
          id: msg.id,
          threadId: msg.threadId,
          subject: metadata.subject,
          sender: metadata.sender,
          recipients: metadata.recipients,
          ccRecipients: metadata.ccRecipients,
          date: metadata.date,
          snippet: msg.snippet,
          body: body,
          labels: msg.labelIds || []
        };
        const stored = await storeEmailInDatabase(email, userId, auth);
        if (stored) processedEmails.push(stored);
      }
    }
    
    const currentTime = new Date();
    await prisma.user.update({
      where: { id: userId },
      data: { lastEmailSync: currentTime }
    });
    
    console.log(`Successfully processed ${processedEmails.length} emails.`);
    return processedEmails;

  } catch (error) {
    console.error('Error in fetchEmails function:', error);
    throw error;
  }
}

/**
 * GET handler for /api/emails
 */
export async function GET(request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    
    const userId = session.user.id;
    const account = await prisma.account.findFirst({
      where: { userId, provider: 'google' }
    });
    
    if (!account || !account.access_token) {
      return NextResponse.json({ error: 'Google account not connected or missing token' }, { status: 400 });
    }
    
    const hasGmailScopes = account.scope && account.scope.includes('https://www.googleapis.com/auth/gmail.readonly');
    if (!hasGmailScopes) {
      return NextResponse.json({ error: 'Insufficient permissions. Please re-authenticate.', needsReauthentication: true }, { status: 403 });
    }
    
    try {
      await fetchEmails(userId, account);

      const allStoredEmails = await prisma.email.findMany({
        where: { userId: userId },
        orderBy: { receivedAt: 'desc' },
        include: { attachments: true }
      });

      const user = await prisma.user.findUnique({ where: { id: userId } });
      
      return NextResponse.json({ 
        emails: allStoredEmails,
        lastEmailSync: user?.lastEmailSync || null
      });
      
    } catch (error) {
      console.error('Error during email fetch/retrieval process:', error);
      return NextResponse.json({ 
        error: `Error processing emails: ${error.message}`,
        needsReauthentication: error.message?.includes('invalid_grant')
      }, { status: 500 });
    }
  } catch (error) {
    console.error('General error in GET /api/emails:', error);
    return NextResponse.json({ error: 'An unexpected error occurred.' }, { status: 500 });
  }
}

/**
 * PATCH handler for /api/emails (Mark as Read)
 */
export async function PATCH(request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { messageId } = await request.json();
    if (!messageId) {
      return NextResponse.json({ error: 'messageId is required' }, { status: 400 });
    }

    const userId = session.user.id;
    const account = await prisma.account.findFirst({
      where: { userId, provider: 'google' }
    });

    if (!account || !account.access_token) {
      return NextResponse.json({ error: 'Google account not connected or missing token' }, { status: 400 });
    }

    const tokens = {
      access_token: account.access_token,
      refresh_token: account.refresh_token,
      expiry_date: account.expires_at ? account.expires_at * 1000 : null
    };
    const auth = createOAuth2Client(tokens);
    const gmail = google.gmail({ version: 'v1', auth });

    // Gmail API: Remove 'UNREAD' label
    await gmail.users.messages.modify({
      userId: 'me',
      id: messageId,
      requestBody: {
        removeLabelIds: ['UNREAD']
      }
    });

    // Update our local database
    await prisma.email.updateMany({
      where: { messageId: messageId, userId: userId },
      data: { isRead: true }
    });

    console.log(`Successfully marked message ${messageId} as read.`);
    return NextResponse.json({ success: true, messageId });

  } catch (error) {
    console.error('Error in PATCH /api/emails (mark as read):', error);
    if (error.message?.includes('invalid_grant')) {
       return NextResponse.json({ error: 'Token expired or revoked. Please re-authenticate.', needsReauthentication: true }, { status: 401 });
    }
    return NextResponse.json({ error: 'Failed to mark email as read.' }, { status: 500 });
  }
}

/**
 * DELETE handler for /api/emails (Trash Email)
 */
export async function DELETE(request) {
    try {
      const session = await getServerSession(authOptions);
      if (!session || !session.user) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }
  
      const { messageId } = await request.json();
      if (!messageId) {
        return NextResponse.json({ error: 'messageId is required' }, { status: 400 });
      }
  
      const userId = session.user.id;
      const account = await prisma.account.findFirst({
        where: { userId, provider: 'google' }
      });
  
      if (!account || !account.access_token) {
        return NextResponse.json({ error: 'Google account not connected or missing token' }, { status: 400 });
      }
  
      const tokens = {
        access_token: account.access_token,
        refresh_token: account.refresh_token,
        expiry_date: account.expires_at ? account.expires_at * 1000 : null
      };
      const auth = createOAuth2Client(tokens);
      const gmail = google.gmail({ version: 'v1', auth });
  
      // Gmail API: Move the message to trash
      await gmail.users.messages.trash({
        userId: 'me',
        id: messageId,
      });
  
      // Delete the email from our local database
      // The `onDelete: Cascade` in schema.prisma will also delete related attachments
      await prisma.email.deleteMany({
        where: { messageId: messageId, userId: userId },
      });
  
      console.log(`Successfully trashed and deleted message ${messageId}.`);
      return NextResponse.json({ success: true, messageId });
  
    } catch (error) {
      console.error('Error in DELETE /api/emails (trash):', error);
      if (error.message?.includes('invalid_grant')) {
         return NextResponse.json({ error: 'Token expired or revoked. Please re-authenticate.', needsReauthentication: true }, { status: 401 });
      }
      return NextResponse.json({ error: 'Failed to delete email.' }, { status: 500 });
    }
  }