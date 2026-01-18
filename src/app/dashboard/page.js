'use client';

import { useSession, signOut } from "next-auth/react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import Image from "next/image";
import { format, formatDistanceToNow } from "date-fns";

export default function Dashboard() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const [emails, setEmails] = useState([]);
  const [filteredEmails, setFilteredEmails] = useState([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [sortOrder, setSortOrder] = useState('desc');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [needsReauthentication, setNeedsReauthentication] = useState(false);
  const [lastEmailSync, setLastEmailSync] = useState(null);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [stats, setStats] = useState({
    emailCount: 0,
    attachmentCount: 0,
    lastSyncTime: null
  });

  useEffect(() => {
    if (status === "unauthenticated") {
      router.push("/");
    }
  }, [status, router]);
  
  // Auto-fetch emails when session is available
  useEffect(() => {
    if (session?.user?.id) {
      fetchEmails();
      // Set up auto-refresh every 5 minutes
      const refreshInterval = setInterval(fetchEmails, 5 * 60 * 1000);
      return () => clearInterval(refreshInterval);
    }
  }, [session]);
  
  // Calculate stats whenever emails change
  useEffect(() => {
    let emailCount = 0;
    let attachmentCount = 0;
    
    // We need to count unique threads for the email count, not individual messages
    const uniqueThreadIds = new Set(emails.map(e => e.threadId));
    emailCount = uniqueThreadIds.size;
    
    emails.forEach(email => {
      if (email.attachments && email.attachments.length > 0) {
        attachmentCount += email.attachments.length;
      } else if (email.attachmentLinks && email.attachmentLinks.length > 0) {
        attachmentCount += email.attachmentLinks.length;
      }
    });
    
    setStats({
      emailCount: emailCount,
      attachmentCount,
      lastSyncTime: lastEmailSync 
    });
  }, [emails, lastEmailSync]);
  
  
  // Filter and sort
  useEffect(() => {
    let result = [...emails];
    if (searchTerm.trim() !== '') {
      const term = searchTerm.toLowerCase();
      result = result.filter(email => 
        email.sender.toLowerCase().includes(term) ||
        (email.subject && email.subject.toLowerCase().includes(term))
      );
    }
    result.sort((a, b) => {
      const dateA = new Date(a.receivedAt);
      const dateB = new Date(b.receivedAt);
      return sortOrder === 'asc' ? dateA - dateB : dateB - dateA;
    });
    setFilteredEmails(result);
  }, [emails, searchTerm, sortOrder]);
  
  const fetchEmails = async () => {
    try {
      setLoading(true);
      setError(null);
      setNeedsReauthentication(false);
      
      const response = await fetch('/api/emails');
      const data = await response.json();
      
      if (!response.ok) {
        if (response.status === 403) {
          if (data.needsReauthentication) {
            setNeedsReauthentication(true);
            throw new Error('Gmail access permissions required. Please sign out and sign in again.');
          } else {
            throw new Error(data.error || 'Insufficient permissions.');
          }
        } else {
          throw new Error(data.error || `Error fetching emails: ${response.statusText}`);
        }
      }
      
      if (data.lastEmailSync) {
        setLastEmailSync(new Date(data.lastEmailSync));
      }
      
      const sortedEmails = (data.emails || []).sort((a, b) => {
        return new Date(b.receivedAt) - new Date(a.receivedAt);
      });
      
      // Threading Logic
      const threadMap = {};
      sortedEmails.forEach(email => {
        if (!threadMap[email.threadId]) {
          threadMap[email.threadId] = [];
        }
        threadMap[email.threadId].push(email);
      });
      
      Object.values(threadMap).forEach(thread => {
        thread.sort((a, b) => new Date(a.receivedAt) - new Date(b.receivedAt));
      });
      
      const threads = Object.values(threadMap);
      threads.sort((a, b) => {
        const latestA = a[a.length - 1];
        const latestB = b[b.length - 1];
        return new Date(latestB.receivedAt) - new Date(latestA.receivedAt);
      });
      
      const processedEmails = [];
      threads.forEach(thread => {
        thread.forEach((email, index) => {
          processedEmails.push({
            ...email,
            isThreadStart: index === 0,
            isThreadEnd: index === thread.length - 1,
            threadSize: thread.length
          });
        });
      });
      
      setEmails(processedEmails);
    } catch (err) {
      console.error('Error fetching emails:', err);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleMarkAsRead = async (messageId) => {
    const originalEmails = [...emails];
    setEmails(currentEmails =>
      currentEmails.map(email =>
        email.messageId === messageId ? { ...email, isRead: true } : email
      )
    );

    try {
      const response = await fetch('/api/emails', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messageId }),
      });

      if (!response.ok) {
        setEmails(originalEmails);
        setError("Failed to mark email as read on the server.");
      }
    } catch (error) {
      console.error("Error marking email as read:", error);
      setEmails(originalEmails);
      setError("An error occurred. Please try again.");
    }
  };

  const handleDelete = async (threadId, messageId) => {
    if (!window.confirm("Are you sure you want to move this email thread to trash? This action cannot be undone from here.")) {
        return;
    }

    const originalEmails = [...emails];
    // Optimistically remove the entire thread from the UI
    setEmails(currentEmails =>
      currentEmails.filter(email => email.threadId !== threadId)
    );

    try {
      const response = await fetch('/api/emails', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messageId }), // We only need one message ID from the thread to trash the whole thread
      });

      if (!response.ok) {
        setEmails(originalEmails);
        setError("Failed to delete the email on the server.");
      }
    } catch (error) {
      console.error("Error deleting email:", error);
      setEmails(originalEmails);
      setError("An error occurred while deleting the email. Please try again.");
    }
  };


  if (status === "loading") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col">
      {/* Navbar */}
      <nav className="bg-white/80 backdrop-blur-md sticky top-0 z-50 border-b border-gray-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between h-16">
            <div className="flex items-center">
              <span className="text-2xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-blue-600 to-indigo-600">
                GravityEmail
              </span>
            </div>
            
            <div className="flex items-center">
              {session?.user && (
                <div className="relative ml-3">
                  <button 
                    onClick={() => setShowLogoutConfirm(!showLogoutConfirm)}
                    className="flex items-center gap-3 focus:outline-none hover:bg-gray-50 p-2 rounded-lg transition-colors"
                  >
                    <div className="text-right hidden md:block">
                      <p className="text-sm font-semibold text-gray-700">{session.user.name}</p>
                      <p className="text-xs text-gray-500">Free Plan</p>
                    </div>
                    {session.user.image ? (
                      <Image
                        src={session.user.image}
                        alt="Profile"
                        width={40}
                        height={40}
                        className="rounded-full border-2 border-white shadow-sm"
                      />
                    ) : (
                      <div className="w-10 h-10 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center font-bold">
                        {session.user.name?.charAt(0) || 'U'}
                      </div>
                    )}
                  </button>
                  
                  {/* Dropdown */}
                  {showLogoutConfirm && (
                    <div className="absolute right-0 mt-2 w-64 bg-white rounded-xl shadow-2xl py-1 z-50 ring-1 ring-black ring-opacity-5 transform transition-all">
                      <div className="px-4 py-3 border-b border-gray-100 bg-gray-50/50">
                        <p className="text-xs text-gray-500 uppercase font-semibold">Signed in as</p>
                        <p className="text-sm font-medium text-gray-900 truncate">{session.user.email}</p>
                      </div>
                      <div className="p-2">
                        <button
                          onClick={() => signOut({ callbackUrl: '/' })}
                          className="w-full text-left px-4 py-2 text-sm text-red-600 hover:bg-red-50 rounded-lg flex items-center gap-2 transition-colors"
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" /></svg>
                          Sign Out
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </nav>
      
      <main className="flex-grow max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 w-full">
        {/* Stats Row */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
          {[
            { label: 'Email Threads', value: stats.emailCount, color: 'blue', icon: 'M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z' },
            { label: 'Attachments Synced', value: stats.attachmentCount, color: 'green', icon: 'M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13' },
            { label: 'Last Synced', value: stats.lastSyncTime ? formatDistanceToNow(new Date(stats.lastSyncTime), { addSuffix: true }) : 'Never', color: 'purple', icon: 'M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15' }
          ].map((stat, i) => (
            <div key={i} className="bg-white rounded-xl shadow-sm hover:shadow-md transition-shadow p-6 border border-gray-100">
              <div className="flex items-center justify-between mb-4">
                <div className={`p-3 rounded-lg bg-${stat.color}-50 text-${stat.color}-600`}>
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={stat.icon} />
                  </svg>
                </div>
              </div>
              <h3 className="text-gray-500 text-sm font-medium">{stat.label}</h3>
              <p className="text-2xl font-bold text-gray-900 mt-1">{stat.value}</p>
            </div>
          ))}
        </div>

        {/* Action Bar */}
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-4 mb-6 sticky top-20 z-40">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="relative flex-grow max-w-lg">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                <svg className="h-5 w-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
              </div>
              <input
                type="text"
                placeholder="Search by sender or subject..."
                className="block w-full pl-10 pr-3 py-2.5 border border-gray-200 rounded-lg leading-5 bg-gray-50 text-gray-900 placeholder-gray-400 focus:outline-none focus:bg-white focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all sm:text-sm"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
            
            <div className="flex items-center gap-3">
              <select
                className="block w-full pl-3 pr-8 py-2.5 text-base border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent sm:text-sm rounded-lg bg-gray-50"
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value)}
              >
                <option value="desc">Newest First</option>
                <option value="asc">Oldest First</option>
              </select>
              
              <button
                onClick={fetchEmails}
                disabled={loading}
                className="inline-flex items-center px-4 py-2.5 border border-transparent text-sm font-medium rounded-lg text-white bg-blue-600 hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 transition-all disabled:opacity-50"
              >
                <svg className={`w-4 h-4 mr-2 ${loading ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
                {loading ? 'Syncing...' : 'Sync Now'}
              </button>
            </div>
          </div>
        </div>
        
        {/* Email List */}
        <div className="space-y-4">
          {error && (
            <div className="bg-red-50 border-l-4 border-red-500 p-4 rounded-r-lg">
              <div className="flex">
                <div className="flex-shrink-0">
                  <svg className="h-5 w-5 text-red-400" viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                  </svg>
                </div>
                <div className="ml-3">
                  <p className="text-sm text-red-700">{error}</p>
                  {needsReauthentication && (
                    <button
                      onClick={() => signOut({ callbackUrl: '/' })}
                      className="mt-2 text-sm font-medium text-red-700 hover:text-red-600 underline"
                    >
                      Reconnect Google Account
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {!loading && filteredEmails.length === 0 && !error && (
            <div className="text-center py-20 bg-white rounded-xl shadow-sm border border-dashed border-gray-300">
              <svg className="mx-auto h-12 w-12 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
              </svg>
              <h3 className="mt-2 text-sm font-medium text-gray-900">No emails found</h3>
              <p className="mt-1 text-sm text-gray-500">Your inbox is empty. Click "Sync Now" to get started.</p>
            </div>
          )}

          {filteredEmails.reduce((threads, email) => {
            if (email.isThreadStart) {
              const threadEmails = emails.filter(e => e.threadId === email.threadId);
              threads.push({ mainEmail: email, thread: threadEmails });
            }
            return threads;
          }, []).map((thread) => {
            const { mainEmail, thread: threadEmails } = thread;
            const hasAttachments = threadEmails.some(email => 
              (email.attachments && email.attachments.length > 0) || 
              (email.attachmentLinks && email.attachmentLinks.length > 0)
            );
            
            return (
              <div key={mainEmail.id} className="bg-white rounded-xl shadow-sm border border-gray-100 hover:shadow-md transition-shadow overflow-hidden group">
                <div className="p-5">
                  <div className="flex justify-between items-start gap-4">
                    <div className="flex-grow min-w-0">
                      <div className="flex items-center gap-3 mb-1">
                        {!mainEmail.isRead && (
                          <div className="w-2 h-2 bg-blue-500 rounded-full flex-shrink-0" title="Unread"></div>
                        )}
                        <h4 className="font-semibold text-lg text-gray-900 truncate">{mainEmail.subject || "No Subject"}</h4>
                        {threadEmails.length > 1 && (
                          <span className="bg-gray-100 text-gray-600 text-xs px-2 py-0.5 rounded-full font-medium">
                            {threadEmails.length}
                          </span>
                        )}
                        {hasAttachments && (
                          <span className="text-gray-400">
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" /></svg>
                          </span>
                        )}
                      </div>
                      
                      <div className="flex flex-col sm:flex-row sm:items-center text-sm text-gray-500 gap-y-1 sm:gap-x-3 mb-2">
                        <span className="font-medium text-gray-900">{mainEmail.sender}</span>
                        <span className="hidden sm:inline text-gray-300">•</span>
                        <span>{format(new Date(mainEmail.receivedAt), 'MMM d, h:mm a')}</span>
                      </div>

                      <div className="text-sm text-gray-600 line-clamp-2">
                        {mainEmail.snippet}
                      </div>
                    </div>

                    <div className="flex-shrink-0 flex gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
                      <button 
                        onClick={() => handleMarkAsRead(mainEmail.messageId)}
                        disabled={mainEmail.isRead}
                        className="p-2 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-gray-400" 
                        title="Mark as Read"
                      >
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 19v-8.93a2 2 0 01.89-1.664l7-4.666a2 2 0 012.22 0l7 4.666A2 2 0 0121 10.07V19M3 19a2 2 0 002 2h14a2 2 0 002-2M3 19l6.75-4.5M21 19l-6.75-4.5M3 10l6.75 4.5M21 10l-6.75 4.5m0 0l-1.14.76a2 2 0 01-2.22 0l-1.14-.76" /></svg>
                      </button>
                      <button 
                        onClick={() => handleDelete(mainEmail.threadId, mainEmail.messageId)}
                        className="p-2 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg" 
                        title="Delete Thread"
                      >
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </main>

      <footer className="bg-white border-t border-gray-200 mt-auto">
        <div className="max-w-7xl mx-auto py-6 px-4 sm:px-6 lg:px-8">
          <p className="text-center text-sm text-gray-400">
            &copy; {new Date().getFullYear()} GravityEmail. Developed by <span className="font-semibold text-gray-600">HARDIK DHARAIYA</span>.
          </p>
        </div>
      </footer>
    </div>
  );
}