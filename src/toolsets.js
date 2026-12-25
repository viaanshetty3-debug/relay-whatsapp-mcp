// Which tools an AI client sees. By default all of them. Set RELAY_TOOLSET to send fewer, which saves the model's context on every
// conversation: "core" is the everyday set, and extra groups are added with commas, for example RELAY_TOOLSET=core,voice,groups.
// This only changes what the AI is offered; the dashboard still has every tool.
export const TOOLSETS={
  core:['status','list_profiles','list_chats','list_contacts','get_messages','search_messages','inbox_digest','wait_updates','send_message','react_message','mark_read','get_contact_info','list_media','read_media','download_media','send_media','send_voice_note','transcribe_voice_note','save_draft','schedule_message','list_scheduled'],
  messages:['edit_message','delete_message','delete_message_for_me','forward_message','message_info','star_message','pin_message','list_starred','list_links','export_chat','clear_chat','send_event','send_contact','create_poll','get_poll_results','set_presence','subscribe_presence','list_drafts','delete_draft','cancel_scheduled'],
  media:['media_capabilities','analyze_media','get_media_analysis','cancel_media_analysis','delete_cached_media','create_media_upload','upload_media_chunk','read_media_chunk'],
  voice:['list_voices','voice_settings','list_calls','decline_call'],
  groups:['create_group','add_to_group','get_group','update_group','set_chat_settings','set_disappearing_messages'],
  contacts:['edit_contact','delete_contact','block_contact'],
  business:['choose_option','labels'],
  inbox:['suggest_reply_from_history','follow_up','draft_updates','task_row_from_message','activity_alerts'],
};
// Returns the definitions to offer, or throws on a mistyped group name so a typo doesn't silently hide tools.
export function offeredTools(definitions,setting=process.env.RELAY_TOOLSET){
  const value=String(setting||'all').trim().toLowerCase();
  if(!value||value==='all')return definitions;
  const names=new Set();
  for(const group of value.split(/[\s,+]+/).filter(Boolean)){
    if(group==='all')return definitions;
    if(!TOOLSETS[group])throw new Error(`RELAY_TOOLSET: unknown group "${group.slice(0,30)}". Use all, or a list of: ${Object.keys(TOOLSETS).join(', ')}`);
    TOOLSETS[group].forEach(n=>names.add(n));
  }
  names.add('status');names.add('list_profiles');
  return definitions.filter(t=>names.has(t.name));
}
