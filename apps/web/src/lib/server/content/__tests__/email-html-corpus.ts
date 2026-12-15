/**
 * Inbound email HTML bodies in the shapes common mail clients write them:
 * replies, forwards, nested quotes and plain messages. Every person, address
 * and company in here is made up.
 */

export interface EmailHtmlSample {
  name: string
  html: string
}

const lines = (...parts: string[]) => parts.join('\n')

const GMAIL_REPLY = [
  '<div dir="ltr"><div>Hi Sam,</div><div><br></div>',
  '<div>Thanks, that fixed it. Two things I noticed afterwards:</div>',
  '<ul><li>the export still shows the <b>old</b> column name</li>',
  '<li>the <a href="https://acme.example/docs/export">export guide</a> mentions a button I cannot find</li></ul>',
  '<div>Best,</div><div>Alex</div></div><br>',
  '<div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">',
  'On Tue, 3 Mar 2026 at 09:14, Sam Rivera &lt;<a href="mailto:sam@acme.example">sam@acme.example</a>&gt; wrote:<br></div>',
  '<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">',
  '<div dir="ltr"><div>Hi Alex,</div><div><br></div><div>We shipped a fix this morning. Could you try again?</div>',
  '<div><br></div><div>Sam</div></div></blockquote></div>',
].join('')

const GMAIL_NESTED = [
  '<div dir="ltr">Works now, thank you!</div><br>',
  '<div class="gmail_quote"><div dir="ltr" class="gmail_attr">On Wed, Mar 4, 2026 at 10:02 AM Sam Rivera &lt;',
  '<a href="mailto:sam@acme.example" target="_blank">sam@acme.example</a>&gt; wrote:<br></div>',
  '<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">',
  '<div dir="ltr">Please try once more.<br></div><br>',
  '<div class="gmail_quote"><div dir="ltr" class="gmail_attr">On Tue, Mar 3, 2026 at 5:40 PM Alex Kim &lt;',
  '<a href="mailto:alex@example.com" target="_blank">alex@example.com</a>&gt; wrote:<br></div>',
  '<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">',
  '<div dir="ltr">Still broken on my side.</div></blockquote></div></blockquote></div>',
].join('')

const GMAIL_FORWARD = [
  '<div dir="ltr">FYI, see the request below. Can we add it to the board?<br><br>',
  '<div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">---------- Forwarded message ---------<br>',
  'From: <strong class="gmail_sendername" dir="auto">Jo Park</strong> <span dir="auto">&lt;',
  '<a href="mailto:jo@example.com">jo@example.com</a>&gt;</span><br>Date: Mon, 2 Mar 2026 at 16:20<br>',
  'Subject: Dark mode for the dashboard<br>To: Alex Kim &lt;<a href="mailto:alex@example.com">alex@example.com</a>&gt;<br></div><br><br>',
  '<div dir="ltr">It would be great to have a dark theme.</div></div></div>',
].join('')

const GMAIL_INLINE_REPLY = [
  '<div dir="ltr"><div dir="ltr">Answers inline.</div><br>',
  '<div class="gmail_quote"><div dir="ltr" class="gmail_attr">On Thu, Mar 5, 2026 at 8:00 AM Sam Rivera &lt;',
  '<a href="mailto:sam@acme.example">sam@acme.example</a>&gt; wrote:<br></div>',
  '<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">',
  '<div>Which plan are you on?</div></blockquote><div><br></div><div>The team plan.</div>',
  '<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">',
  '<div>And which browser?</div></blockquote><div><br></div><div>Firefox on Linux.</div></div></div>',
].join('')

const GMAIL_SIGNATURE_BELOW_QUOTE = [
  '<div dir="ltr">That works for us, thank you.</div><br>',
  '<div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">On Thu, Mar 5, 2026 at 8:00 AM Sam Rivera &lt;',
  '<a href="mailto:sam@acme.example">sam@acme.example</a>&gt; wrote:<br></div>',
  '<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">',
  '<div dir="ltr">We can move the call to Friday.</div></blockquote></div>',
  '<div><br clear="all"></div><div><br></div><span class="gmail_signature_prefix">-- </span><br>',
  '<div dir="ltr" class="gmail_signature"><div dir="ltr">Alex Kim<br>Example Co</div></div>',
].join('')

const GMAIL_NEW_MESSAGE = [
  '<div dir="ltr"><div>Hello,</div><div><br></div>',
  '<div>I would like to suggest a <i>weekly digest</i> email. Right now I only hear about updates when I log in.</div>',
  '<div><br></div><div>Steps I take today:</div><ol><li>Open the portal</li><li>Sort by <b>recent</b></li><li>Scroll</li></ol>',
  '<div><img src="https://cdn.example.com/screens/digest.png" alt="mock-up" width="480" height="320"><br></div>',
  '<div><br></div><div>Thanks!</div>',
  '<div><div dir="ltr" class="gmail_signature" data-smartmail="gmail_signature"><div dir="ltr">Alex Kim<br>Operations, Example Co<br>',
  '<a href="https://example.com">example.com</a></div></div></div></div>',
].join('')

const GMAIL_GERMAN_REPLY = [
  '<div dir="ltr">Danke, das hat geholfen.</div><br>',
  '<div class="gmail_quote"><div dir="ltr" class="gmail_attr">Am Di., 3. März 2026 um 09:14 Uhr schrieb Sam Rivera &lt;',
  '<a href="mailto:sam@acme.example">sam@acme.example</a>&gt;:<br></div>',
  '<blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px #ccc solid;padding-left:1ex">Bitte erneut versuchen.</blockquote></div>',
].join('')

const OUTLOOK_DESKTOP_REPLY = lines(
  '<html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">',
  '<head><meta http-equiv="Content-Type" content="text/html; charset=utf-8">',
  '<style><!-- p.MsoNormal, li.MsoNormal, div.MsoNormal {margin:0cm; font-size:11.0pt; font-family:"Calibri",sans-serif;} --></style></head>',
  '<body lang="EN-GB" link="#0563C1" vlink="#954F72"><div class="WordSection1">',
  '<p class="MsoNormal">Hi Sam,<o:p></o:p></p><p class="MsoNormal"><o:p>&nbsp;</o:p></p>',
  '<p class="MsoNormal">Yes, please go ahead and enable it for the whole team.<o:p></o:p></p>',
  '<p class="MsoNormal"><o:p>&nbsp;</o:p></p><p class="MsoNormal">Kind regards,<br>Morgan<o:p></o:p></p>',
  '<p class="MsoNormal"><o:p>&nbsp;</o:p></p>',
  '<div style="border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0cm 0cm 0cm">',
  '<p class="MsoNormal"><b><span lang="EN-US">From:</span></b><span lang="EN-US"> Sam Rivera &lt;sam@acme.example&gt; <br>',
  '<b>Sent:</b> 03 March 2026 09:14<br><b>To:</b> Morgan Lee &lt;morgan@example.com&gt;<br>',
  '<b>Subject:</b> RE: Single sign-on<o:p></o:p></span></p></div>',
  '<p class="MsoNormal"><o:p>&nbsp;</o:p></p><p class="MsoNormal">Shall I enable it for everyone?<o:p></o:p></p>',
  '</div></body></html>'
)

const OUTLOOK_DESKTOP_FORWARD = lines(
  '<html><body lang="EN-US"><div class="WordSection1">',
  '<p class="MsoNormal">Forwarding this to support, the customer asked about invoices.<o:p></o:p></p>',
  '<p class="MsoNormal"><o:p>&nbsp;</o:p></p>',
  '<div><div style="border:none;border-top:solid #B5C4DF 1.0pt;padding:3.0pt 0in 0in 0in">',
  '<p class="MsoNormal"><b><span style="font-size:10.0pt;font-family:&quot;Tahoma&quot;,sans-serif">From:</span></b>',
  '<span style="font-size:10.0pt;font-family:&quot;Tahoma&quot;,sans-serif"> Jo Park [mailto:jo@example.com] <br>',
  '<b>Sent:</b> Monday, March 2, 2026 4:20 PM<br><b>To:</b> Morgan Lee<br><b>Subject:</b> Invoice copies<o:p></o:p></span></p></div></div>',
  '<p class="MsoNormal"><o:p>&nbsp;</o:p></p><p class="MsoNormal">Where can I download last year&#8217;s invoices?<o:p></o:p></p>',
  '</div></body></html>'
)

const OUTLOOK_DESKTOP_NEW_WITH_DIVIDER_SIGNATURE = lines(
  '<html><body lang="EN-GB"><div class="WordSection1">',
  '<p class="MsoNormal">Hello team,<o:p></o:p></p>',
  '<p class="MsoNormal">Our users keep asking for CSV import. Is it on the roadmap?<o:p></o:p></p>',
  '<div style="border:none;border-top:solid #CCCCCC 1.0pt;padding:4.0pt 0cm 0cm 0cm">',
  '<p class="MsoNormal"><b>Morgan Lee</b> | Head of Support | Example Co<o:p></o:p></p>',
  '<p class="MsoNormal">Phone: 555 0100<o:p></o:p></p></div>',
  '<p class="MsoNormal">P.S. Sent: the sample file separately.<o:p></o:p></p>',
  '</div></body></html>'
)

const OUTLOOK_WEB_REPLY = lines(
  '<html><head><meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1">',
  '<style type="text/css" style="display:none;"> P {margin-top:0;margin-bottom:0;} </style></head><body dir="ltr">',
  '<div class="elementToProof" style="font-family: Aptos, Calibri, Helvetica, sans-serif; font-size: 12pt; color: rgb(0, 0, 0);">',
  'That works for us. Please schedule it for Friday.</div>',
  '<div class="elementToProof" style="font-family: Aptos, Calibri, Helvetica, sans-serif; font-size: 12pt; color: rgb(0, 0, 0);"><br></div>',
  '<div id="appendonsend"></div><hr style="display:inline-block;width:98%" tabindex="-1">',
  '<div id="divRplyFwdMsg" dir="ltr"><font face="Calibri, sans-serif" style="font-size:11pt" color="#000000"><b>From:</b> Sam Rivera &lt;sam@acme.example&gt;<br>',
  '<b>Sent:</b> Tuesday, March 3, 2026 9:14 AM<br><b>To:</b> Morgan Lee &lt;morgan@example.com&gt;<br><b>Subject:</b> Maintenance window</font>',
  '<div>&nbsp;</div></div><div class="BodyFragment"><font size="2"><span style="font-size:11pt;"><div class="PlainText">',
  'Would Friday at 18:00 suit you?</div></span></font></div></body></html>'
)

const OUTLOOK_WEB_FORWARD = lines(
  '<html><body dir="ltr"><div class="elementToProof" style="font-size: 12pt;">Can someone pick this up?</div>',
  '<div id="appendonsend"></div><hr style="display:inline-block;width:98%" tabindex="-1">',
  '<div id="divRplyFwdMsg" dir="ltr"><font face="Calibri, sans-serif" style="font-size:11pt" color="#000000"><b>From:</b> Jo Park &lt;jo@example.com&gt;<br>',
  '<b>Sent:</b> Monday, March 2, 2026 4:20 PM<br><b>To:</b> Morgan Lee &lt;morgan@example.com&gt;<br><b>Subject:</b> Fw: Login loop</font>',
  '<div>&nbsp;</div></div><div>After I sign in I land on the sign-in page again.</div></body></html>'
)

const OUTLOOK_MESSAGE_HEADER_REPLY = lines(
  '<html><body><div dir="ltr" align="left"><span class="123456789-03032026"><font face="Arial" size="2">',
  'Confirmed, thank you.</font></span></div><br>',
  '<div class="OutlookMessageHeader" lang="en-us" dir="ltr" align="left"><hr tabindex="-1">',
  '<font face="Tahoma" size="2"><b>From:</b> Sam Rivera [mailto:sam@acme.example] <br><b>Sent:</b> Tuesday, March 03, 2026 9:14 AM<br>',
  '<b>To:</b> Morgan Lee<br><b>Subject:</b> Order confirmation<br></font><br></div>',
  '<div>Please confirm the order.</div></body></html>'
)

const OUTLOOK_MESSAGE_HEADER_UNQUOTED = lines(
  '<HTML><BODY><DIV><FONT face=Arial size=2>Received, thanks.</FONT></DIV>',
  '<DIV class=OutlookMessageHeader lang=en-us dir=ltr align=left><HR tabIndex=-1>',
  '<FONT face=Tahoma size=2><B>From:</B> Sam Rivera<BR><B>Sent:</B> Tuesday, March 03, 2026<BR></FONT></DIV>',
  '<DIV>The parcel left today.</DIV></BODY></HTML>'
)

const OUTLOOK_ORIGINAL_MESSAGE = lines(
  '<html><body><p class="MsoPlainText">No, the second option please.</p>',
  '<p class="MsoPlainText">&nbsp;</p>',
  '<p class="MsoPlainText">-----Original Message-----<br>From: Sam Rivera &lt;sam@acme.example&gt;<br>',
  'Sent: 03 March 2026 09:14<br>To: Morgan Lee<br>Subject: Options</p>',
  '<p class="MsoPlainText">Which option do you prefer?</p></body></html>'
)

const SPACED_ORIGINAL_MESSAGE = lines(
  '<div>Agreed.</div>',
  '<div>--- Original Message ---</div>',
  '<div>From: sam@acme.example</div><div>Shall we proceed?</div>'
)

const TWO_DASH_ORIGINAL_MESSAGE = lines(
  '<div>My note has a heading:</div>',
  '<div>-- Original Message --</div>',
  '<div>that is not a client separator, so it stays.</div>'
)

const OUTLOOK_MOBILE_REPLY = lines(
  '<html><body><div dir="ltr"><div dir="ltr">Sounds good, see you then.</div><div><br></div>',
  '<div id="ms-outlook-mobile-signature">Sent from my phone</div></div>',
  '<div id="mail-editor-reference-message-container"><hr style="display:inline-block;width:98%" tabindex="-1">',
  '<div id="divRplyFwdMsg" dir="ltr"><font face="Calibri, sans-serif" style="font-size:11pt" color="#000000"><b>From:</b> Sam Rivera<br>',
  '<b>Sent:</b> Tuesday, March 3, 2026 9:14:02 AM<br><b>To:</b> Morgan Lee<br><b>Subject:</b> Call</font><div>&nbsp;</div></div>',
  '<div>Call at 3?</div></div></body></html>'
)

const APPLE_MAIL_REPLY = [
  '<html><head><meta http-equiv="content-type" content="text/html; charset=utf-8"></head>',
  '<body style="overflow-wrap: break-word; -webkit-nbsp-mode: space; line-break: after-white-space;">',
  'Hi Sam,<div><br></div><div>Yes, the new build fixes it. Screenshot attached.</div><div><br></div><div>Robin</div>',
  '<div><br><blockquote type="cite"><div>On 3 Mar 2026, at 09:14, Sam Rivera &lt;sam@acme.example&gt; wrote:</div>',
  '<br class="Apple-interchange-newline"><div><div>Could you check the new build?</div></div></blockquote></div><br></body></html>',
].join('')

const APPLE_MAIL_LINKED_ADDRESS = [
  '<div>My answer is yes.</div>',
  '<div><br><blockquote type="cite"><div>On Mar 3, 2026, at 9:14 AM, Sam Rivera &lt;',
  '<a href="mailto:sam@acme.example">sam@acme.example</a>&gt; wrote:</div><br>',
  '<div><div>Do you want to renew?</div></div></blockquote></div>',
].join('')

const APPLE_MAIL_NESTED = [
  '<div dir="auto">Third reply, on top.</div>',
  '<div><br><blockquote type="cite"><div>On 4 Mar 2026, at 10:02, Sam Rivera &lt;sam@acme.example&gt; wrote:</div><br>',
  '<div><div>Second reply.</div><div><br><blockquote type="cite">',
  '<div>On 3 Mar 2026, at 17:40, Robin Diaz &lt;robin@example.com&gt; wrote:</div><br><div>First message.</div></blockquote></div></div>',
  '</blockquote></div>',
].join('')

const APPLE_MAIL_REPLY_TO_MESSAGE_WITH_QUOTE = [
  '<html><body style="overflow-wrap: break-word;">Thanks, that answers it.<div><br></div><div>Robin</div>',
  '<div><br><blockquote type="cite"><div>On 4 Mar 2026, at 11:30, Sam Rivera &lt;sam@acme.example&gt; wrote:</div>',
  '<br class="Apple-interchange-newline"><div><div>You asked:</div>',
  '<blockquote>Does the export include archived posts?</blockquote>',
  '<div>It does, since last week.</div><div>Sam Rivera<br>Acme Support</div></div></blockquote></div><br></body></html>',
].join('')

const APPLE_MAIL_FORWARD = [
  '<html><body style="overflow-wrap: break-word;">Passing this along.<br><div><br>',
  '<blockquote type="cite"><div>Begin forwarded message:</div><br class="Apple-interchange-newline">',
  '<div style="margin: 0px;"><span style="font-family: -webkit-system-font;"><b>From: </b></span>Jo Park &lt;jo@example.com&gt;<br></div>',
  '<div style="margin: 0px;"><span><b>Subject: </b></span><b>Dark mode</b><br></div>',
  '<div style="margin: 0px;"><span><b>Date: </b></span>2 March 2026 at 16:20:11 GMT<br></div>',
  '<div style="margin: 0px;"><span><b>To: </b></span>Robin Diaz &lt;robin@example.com&gt;<br></div><br>',
  '<div><div>Please add a dark theme.</div></div></blockquote></div><br></body></html>',
].join('')

const IOS_MAIL_REPLY = [
  '<html><head><meta http-equiv="content-type" content="text/html; charset=utf-8"></head><body dir="auto">',
  '<div dir="ltr">Perfect, thanks</div><div dir="ltr"><br><blockquote type="cite">On 3 Mar 2026, at 09:14, Sam Rivera &lt;',
  '<a href="mailto:sam@acme.example">sam@acme.example</a>&gt; wrote:<br><br></blockquote></div>',
  '<blockquote type="cite"><div dir="ltr">Your refund is on its way.</div></blockquote></body></html>',
].join('')

const THUNDERBIRD_REPLY = lines(
  '<!DOCTYPE html><html><head><meta http-equiv="Content-Type" content="text/html; charset=UTF-8"></head><body>',
  '<p>Hello Sam,</p><p>the second link returns a 404 for me. Everything else is fine.</p><p>Regards<br>Chris</p>',
  '<div class="moz-cite-prefix">On 03/03/2026 09:14, Sam Rivera wrote:<br></div>',
  '<blockquote type="cite" cite="mid:abc123@acme.example">',
  '<meta http-equiv="content-type" content="text/html; charset=UTF-8"><p>Here are the two links.</p></blockquote>',
  '<br></body></html>'
)

const THUNDERBIRD_NESTED = lines(
  '<html><body><p>Top reply.</p>',
  '<div class="moz-cite-prefix">On 04/03/2026 10:02, Sam Rivera wrote:<br></div>',
  '<blockquote type="cite" cite="mid:def456@acme.example"><p>Middle reply.</p>',
  '<div class="moz-cite-prefix">On 03/03/2026 17:40, Chris Novak wrote:<br></div>',
  '<blockquote type="cite" cite="mid:ghi789@example.com"><p>First message.</p></blockquote></blockquote>',
  '</body></html>'
)

const THUNDERBIRD_INLINE_REPLY = lines(
  '<html><body><div class="moz-cite-prefix">On 03/03/2026 09:14, Sam Rivera wrote:<br></div>',
  '<blockquote type="cite" cite="mid:abc123@acme.example"><p>Is Tuesday fine?</p></blockquote>',
  '<p>Tuesday is fine.</p>',
  '<blockquote type="cite" cite="mid:abc123@acme.example"><p>Morning or afternoon?</p></blockquote>',
  '<p>Afternoon.</p></body></html>'
)

const THUNDERBIRD_REPLY_BELOW_QUOTE = lines(
  '<!DOCTYPE html><html><head><meta http-equiv="Content-Type" content="text/html; charset=UTF-8"></head><body>',
  '<div class="moz-cite-prefix">On 03/03/2026 16:02, Sam Rivera wrote:<br></div>',
  '<blockquote type="cite" cite="mid:abc124@acme.example">Which region is your workspace in?<br>',
  'And do you use a custom domain?</blockquote>',
  '<p>We are in <b>eu-west</b>, and yes, <a class="moz-txt-link-freetext" href="https://help.example.com">https://help.example.com</a> is our domain.</p>',
  '<pre class="moz-signature" cols="72">-- ',
  'Chris Novak</pre></body></html>'
)

const THUNDERBIRD_FORWARD = lines(
  '<html><body><p>For the support queue.</p>',
  '<div class="moz-forward-container"><br><br>-------- Forwarded Message --------',
  '<table class="moz-email-headers-table" cellspacing="0" cellpadding="0" border="0"><tbody>',
  '<tr><th valign="BASELINE" nowrap="nowrap" align="RIGHT">Subject: </th><td>Export fails</td></tr>',
  '<tr><th valign="BASELINE" nowrap="nowrap" align="RIGHT">Date: </th><td>Mon, 2 Mar 2026 16:20:11 +0000</td></tr>',
  '<tr><th valign="BASELINE" nowrap="nowrap" align="RIGHT">From: </th><td>Jo Park <a class="moz-txt-link-rfc2396E" href="mailto:jo@example.com">&lt;jo@example.com&gt;</a></td></tr>',
  '</tbody></table><br><br><p>The export stops at row 500.</p></div></body></html>'
)

const YAHOO_REPLY = [
  '<html><head></head><body><div class="ydp1a2b3c4dyahoo-style-wrap" style="font-family:Helvetica Neue, Helvetica, Arial, sans-serif;font-size:13px;">',
  '<div dir="ltr" data-setdir="false">Great, that solved it.</div><div><br></div></div>',
  '<div id="ydp5e6f7a8byahoo_quoted_1234567890" class="ydp5e6f7a8byahoo_quoted">',
  '<div style="font-family:\'Helvetica Neue\', Helvetica, Arial, sans-serif;font-size:13px;color:#26282a;">',
  '<div>On Tuesday, 3 March 2026 at 09:14:02 GMT, Sam Rivera &lt;sam@acme.example&gt; wrote:</div><div><br></div><div><br></div>',
  '<div>Try clearing the cache.</div></div></div></body></html>',
].join('')

const YAHOO_REPLY_TO_MESSAGE_WITH_QUOTE = [
  '<html><body><div class="yahoo-style-wrap" style="font-family:Helvetica Neue, Helvetica, Arial, sans-serif;font-size:13px;">',
  '<div dir="ltr">Thanks, that answers it.</div></div>',
  '<div id="yahoo_quoted_2222222222" class="yahoo_quoted"><div style="font-family:\'Helvetica Neue\', Helvetica, Arial, sans-serif;font-size:13px;color:#26282a;">',
  '<div>On Wednesday, 4 March 2026 at 11:30:02 GMT, Sam Rivera &lt;sam@acme.example&gt; wrote:</div><div><br></div>',
  '<div><div id="yiv2222222222"><div>You asked:</div>',
  '<blockquote>Does the export include archived posts?</blockquote>',
  '<div>It does, since last week.</div><div>Sam Rivera<br>Acme Support</div></div></div></div></div></body></html>',
].join('')

const YAHOO_PLAIN_CLASS_REPLY = [
  '<div>Thanks!</div>',
  '<div class="yahoo_quoted" id="yahoo_quoted_42"><div>On Tuesday, March 3, 2026, 9:14 AM, Sam Rivera wrote:</div>',
  '<blockquote>Anything else?</blockquote></div>',
].join('')

const PROTON_REPLY = [
  '<div style="font-family: Arial, sans-serif; font-size: 14px;">Understood, I will wait.</div>',
  '<div class="protonmail_quote">On Tuesday, 3 March 2026 at 09:14, Sam Rivera &lt;sam@acme.example&gt; wrote:<br>',
  '<blockquote class="protonmail_quote" type="cite"><div>It will take two days.</div></blockquote></div>',
].join('')

const PLAIN_PARAGRAPHS = lines(
  '<html><body>',
  '<h2>Feature request</h2>',
  '<p>We would love <strong>keyboard shortcuts</strong> in the inbox.</p>',
  '<p>For example:</p>',
  '<pre><code>j / k   next and previous\ne       archive</code></pre>',
  '<p>See <a href="https://example.com/shortcuts">how others do it</a>.</p>',
  '</body></html>'
)

// Thunderbird writes a plain-text signature in a `pre`.
const THUNDERBIRD_NEW_MESSAGE = lines(
  '<html><head><meta http-equiv="content-type" content="text/html; charset=UTF-8"></head><body>',
  '<p>Could you add an export for the roadmap?</p>',
  '<p>Thanks.<br></p>',
  '<pre class="moz-signature" cols="72">-- ',
  'Jo Park',
  'Example Ltd, 1 High Street',
  'https://example.com/jo</pre>',
  '</body></html>'
)

// A plain-text message sent as HTML: the whole body in one `pre`.
const PLAIN_TEXT_IN_PRE = [
  '<html><body><pre style="white-space: pre-wrap; word-wrap: break-word">Hello,',
  '',
  'The export finished but two columns are missing:',
  '  - status',
  '  - owner',
  '',
  'See https://en.wikipedia.org/wiki/Comma-separated_values_(disambiguation) for the format,',
  'or HTTPS://EXAMPLE.COM/Docs.',
  '',
  'Bye',
  'Sam',
  '</pre></body></html>',
].join('\n')

// The way a code host writes a commit in a notification: a link around code.
const NOTIFICATION_WITH_LINKED_CODE = lines(
  '<p>Merged <a href="https://git.example.com/o/r/pull/1">#1</a> into <code>main</code>.</p>',
  '<p><a href="https://git.example.com/o/r/commit/abc1234"><code>abc1234</code></a> fix the export</p>',
  '<pre><code>diff --git a/x b/x\n+added\n-removed</code></pre>'
)

const PLAIN_TABLE_MESSAGE = lines(
  '<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">',
  '<table role="presentation" width="600" style="border-top:4px solid #2255aa"><tr><td style="padding:16px">',
  '<h1 style="margin:0">Order 1042</h1><p>Two items could not be delivered.</p></td></tr>',
  '<tr><th align="left">Item</th><th align="left">Qty</th></tr>',
  '<tr><td>Blue widget</td><td>2</td></tr><tr><td>Red widget</td><td>1</td></tr>',
  '</table></td></tr></table>'
)

const PROSE_WITH_ATTRIBUTION_WORDS = [
  '<p>On Monday my colleague wrote: please move the release. I think we should keep the date.</p>',
  '<p>On the other hand, nobody wrote: anything down.</p><p>Thoughts?</p>',
].join('')

const PROSE_WITH_SEPARATOR_WORDS = [
  '<p>Our old mail client wrote a line above every reply.</p>',
  '<p>-----Original Message----- is what it looked like, and people still type it.</p>',
  '<p>Could the export leave that line out?</p>',
].join('')

const MID_REPLY_BLOCKQUOTE = [
  '<div>As your docs say:</div>',
  '<blockquote>Exports include every column.</blockquote>',
  '<div>Mine is missing the status column.</div>',
].join('')

const SIGNATURE_DIVIDER_ONLY = [
  '<div>Here is the answer you asked for.</div>',
  '<div style="border-top:1px solid #ccc;padding-top:8px"><p>Extra detail below the divider.</p></div>',
].join('')

const OUTLOOK_REPLY_TO_GMAIL_THREAD = lines(
  '<div class="WordSection1"><p class="MsoNormal">Adding Jo.<o:p></o:p></p>',
  '<div style="border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0cm 0cm 0cm">',
  '<p class="MsoNormal"><b>From:</b> Alex Kim &lt;alex@example.com&gt;<br><b>Sent:</b> 04 March 2026 10:02<br><b>To:</b> Morgan Lee<o:p></o:p></p></div>',
  '<div><p class="MsoNormal">Works now.<o:p></o:p></p></div>',
  '<div class="gmail_quote"><div class="gmail_attr">On Tue, 3 Mar 2026 at 09:14, Sam Rivera &lt;sam@acme.example&gt; wrote:</div>',
  '<blockquote class="gmail_quote">Try again.</blockquote></div></div>'
)

// Markup a client would rarely write but a parser, a gateway or a hand edit can.
const UPPERCASE_QUOTE_TAG = '<DIV>Fine by me.</DIV><DIV CLASS="gmail_quote">older text</DIV>'
const UNQUOTED_REPLY_HEADER_ID =
  '<div>Reply above.</div><div id=divRplyFwdMsg dir=ltr><b>From:</b> Sam</div><div>older text</div>'
const SINGLE_QUOTED_CLASS = "<div>Kept.</div><div class='gmail_quote'>also kept</div>"
const ANGLE_BRACKET_IN_ATTRIBUTE =
  '<div>Kept.</div><div title="a > b" class="gmail_quote">kept too</div><div class="x > gmail_quote">older text</div>'
const TAG_INSIDE_BROKEN_TAG = '<div>Kept.</div><div <div class="gmail_quote">older text</div>'
const QUOTE_CLASS_ON_OTHER_TAG =
  '<p>Kept.</p><span class="gmail_quote">kept: not a div or blockquote</span><p>Kept as well.</p>'
const QUOTE_CLASS_LOOKALIKE =
  '<div>Kept.</div><div class="my_gmail_quotes gmail_quoted">still mine</div>'
const MESSAGE_HEADER_ON_CLOSING_ID =
  '<p>Kept.</p><p id="x_OutlookMessageHeader_1">older header</p><p>older text</p>'

export const EMAIL_HTML_SAMPLES: readonly EmailHtmlSample[] = [
  { name: 'gmail reply', html: GMAIL_REPLY },
  { name: 'gmail nested replies', html: GMAIL_NESTED },
  { name: 'gmail forward', html: GMAIL_FORWARD },
  { name: 'gmail inline reply', html: GMAIL_INLINE_REPLY },
  { name: 'gmail reply with the signature below the quote', html: GMAIL_SIGNATURE_BELOW_QUOTE },
  { name: 'gmail new message with signature', html: GMAIL_NEW_MESSAGE },
  { name: 'gmail reply with a German attribution line', html: GMAIL_GERMAN_REPLY },
  { name: 'outlook desktop reply', html: OUTLOOK_DESKTOP_REPLY },
  { name: 'outlook desktop forward', html: OUTLOOK_DESKTOP_FORWARD },
  {
    name: 'outlook desktop new message with a divider above the signature',
    html: OUTLOOK_DESKTOP_NEW_WITH_DIVIDER_SIGNATURE,
  },
  { name: 'outlook web reply', html: OUTLOOK_WEB_REPLY },
  { name: 'outlook web forward', html: OUTLOOK_WEB_FORWARD },
  { name: 'outlook mobile reply', html: OUTLOOK_MOBILE_REPLY },
  { name: 'outlook message header reply', html: OUTLOOK_MESSAGE_HEADER_REPLY },
  {
    name: 'outlook message header with unquoted attributes',
    html: OUTLOOK_MESSAGE_HEADER_UNQUOTED,
  },
  { name: 'outlook original message separator', html: OUTLOOK_ORIGINAL_MESSAGE },
  { name: 'spaced original message separator', html: SPACED_ORIGINAL_MESSAGE },
  { name: 'two-dash original message heading', html: TWO_DASH_ORIGINAL_MESSAGE },
  { name: 'outlook reply on top of a gmail thread', html: OUTLOOK_REPLY_TO_GMAIL_THREAD },
  { name: 'apple mail reply', html: APPLE_MAIL_REPLY },
  { name: 'apple mail reply with a linked address', html: APPLE_MAIL_LINKED_ADDRESS },
  { name: 'apple mail nested replies', html: APPLE_MAIL_NESTED },
  {
    name: 'apple mail reply to a message that holds a quote',
    html: APPLE_MAIL_REPLY_TO_MESSAGE_WITH_QUOTE,
  },
  { name: 'apple mail forward', html: APPLE_MAIL_FORWARD },
  { name: 'ios mail reply', html: IOS_MAIL_REPLY },
  { name: 'thunderbird reply', html: THUNDERBIRD_REPLY },
  { name: 'thunderbird nested replies', html: THUNDERBIRD_NESTED },
  { name: 'thunderbird inline reply', html: THUNDERBIRD_INLINE_REPLY },
  { name: 'thunderbird reply below the quote', html: THUNDERBIRD_REPLY_BELOW_QUOTE },
  { name: 'thunderbird forward', html: THUNDERBIRD_FORWARD },
  { name: 'yahoo reply', html: YAHOO_REPLY },
  { name: 'yahoo reply to a message that holds a quote', html: YAHOO_REPLY_TO_MESSAGE_WITH_QUOTE },
  { name: 'yahoo reply with the plain class', html: YAHOO_PLAIN_CLASS_REPLY },
  { name: 'proton reply', html: PROTON_REPLY },
  { name: 'plain paragraphs, heading and code', html: PLAIN_PARAGRAPHS },
  { name: 'plain table message', html: PLAIN_TABLE_MESSAGE },
  { name: 'thunderbird new message with a plain-text signature', html: THUNDERBIRD_NEW_MESSAGE },
  { name: 'plain-text message in a pre', html: PLAIN_TEXT_IN_PRE },
  { name: 'notification with a link around code', html: NOTIFICATION_WITH_LINKED_CODE },
  { name: 'prose that mentions who wrote what', html: PROSE_WITH_ATTRIBUTION_WORDS },
  { name: 'prose that uses separator words in a sentence', html: PROSE_WITH_SEPARATOR_WORDS },
  { name: 'blockquote in the middle of a reply', html: MID_REPLY_BLOCKQUOTE },
  { name: 'divider with no header after it', html: SIGNATURE_DIVIDER_ONLY },
  { name: 'uppercase quote tag', html: UPPERCASE_QUOTE_TAG },
  { name: 'unquoted reply header id', html: UNQUOTED_REPLY_HEADER_ID },
  { name: 'single-quoted class', html: SINGLE_QUOTED_CLASS },
  { name: 'angle bracket inside an attribute', html: ANGLE_BRACKET_IN_ATTRIBUTE },
  { name: 'tag opened inside an unfinished tag', html: TAG_INSIDE_BROKEN_TAG },
  { name: 'quote class on another tag', html: QUOTE_CLASS_ON_OTHER_TAG },
  { name: 'class that only resembles a quote class', html: QUOTE_CLASS_LOOKALIKE },
  { name: 'message header name inside an id', html: MESSAGE_HEADER_ON_CLOSING_ID },
]
