package com.vow.app.ui.screens.chats

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Card
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.vow.app.data.model.Match
import com.vow.app.ui.theme.VowColors
import com.vow.app.ui.theme.VowShapes
import coil.compose.AsyncImage

@Composable
fun ChatsScreen(
    onChatClick: (String) -> Unit
) {
    val matches = remember { mutableStateOf<List<Match>>(getMockChats()) }

    Column(
        modifier = Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.Top
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(16.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text("Chats", fontSize = 24.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold, color = VowColors.OnBackground)
        }

        if (matches.value.isEmpty()) {
            Box(
                modifier = Modifier.fillMaxSize(),
                contentAlignment = Alignment.Center
            ) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(16.dp)
                ) {
                    Icon(
                        imageVector = androidx.compose.material.icons.Icons.Default.ChatBubbleOutline,
                        contentDescription = "No chats",
                        tint = VowColors.OnSurfaceMuted,
                        modifier = Modifier.size(64.dp)
                    )
                    Text("No conversations yet", fontSize = 20.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium, color = VowColors.OnSurface)
                    Text("Match with someone to start chatting!", fontSize = 16.sp, color = VowColors.OnSurfaceVariant, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                }
            }
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                verticalArrangement = Arrangement.spacedBy(8.dp),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp)
            ) {
                items(matches.value) { match ->
                    ChatCard(
                        match = match,
                        onClick = { onChatClick(match.id) }
                    )
                }
            }
        }
    }
}

@Composable
fun ChatCard(
    match: Match,
    onClick: () -> Unit
) {
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp),
        shape = VowShapes.medium,
        colors = androidx.compose.material3.CardDefaults.cardColors(containerColor = VowColors.Surface),
        onClick = onClick
    ) {
        Row(
            modifier = Modifier.padding(12.dp)
        ) {
            // User photo
            AsyncImage(
                model = match.user.getMainPhotoUrl() ?: "",
                contentDescription = match.user.name,
                modifier = Modifier.size(56.dp).clip(VowShapes.circle),
                contentScale = androidx.compose.foundation.layout.ContentScale.Crop
            )

            androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(12.dp))

            // Chat info
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Row(
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = match.user.name,
                        fontSize = 16.sp,
                        fontWeight = androidx.compose.ui.text.font.FontWeight.Medium,
                        color = VowColors.OnBackground
                    )
                    match.lastMessage?.let { msg ->
                        Text(
                            text = formatTime(msg.createdAt),
                            fontSize = 12.sp,
                            color = VowColors.OnSurfaceMuted
                        )
                    }
                }

                match.lastMessage?.let { msg ->
                    Row(
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text(
                            text = if (msg.senderId == "current_user") "You: ${msg.content}" else msg.content,
                            fontSize = 14.sp,
                            color = VowColors.OnSurfaceVariant,
                            maxLines = 1,
                            overflow = androidx.compose.ui.text.TextOverflow.Ellipsis
                        )
                        if (msg.isRead && msg.senderId != "current_user") {
                            Icon(
                                imageVector = androidx.compose.material.icons.Icons.Default.DoneAll,
                                contentDescription = "Read",
                                tint = VowColors.Primary,
                                modifier = Modifier.size(16.dp)
                            )
                        }
                    }
                }
            }

            // Unread badge
            if (match.unreadCount > 0) {
                Box(
                    modifier = Modifier
                        .width(20.dp)
                        .height(20.dp)
                        .background(VowColors.Primary, VowShapes.circle)
                        .padding(top = 4.dp)
                ) {
                    androidx.compose.foundation.layout.Box(
                        modifier = Modifier.align(Alignment.Center)
                    ) {
                        Text(
                            text = match.unreadCount.toString(),
                            fontSize = 10.sp,
                            fontWeight = androidx.compose.ui.text.font.FontWeight.Bold,
                            color = VowColors.OnPrimary,
                            textAlign = androidx.compose.ui.text.style.TextAlign.Center
                        )
                    }
                }
            }
        }
    }
}

fun formatTime(isoString: String): String {
    return try {
        val date = java.time.Instant.parse(isoString).atZone(java.time.ZoneId.systemDefault()).toLocalDateTime()
        val now = java.time.LocalDateTime.now()
        if (date.toLocalDate() == now.toLocalDate()) {
            date.format(java.time.format.DateTimeFormatter.ofPattern("HH:mm"))
        } else if (date.toLocalDate() == now.minusDays(1).toLocalDate()) {
            "Yesterday"
        } else {
            date.format(java.time.format.DateTimeFormatter.ofPattern("MMM d"))
        }
    } catch (e: Exception) {
        ""
    }
}

fun getMockChats(): List<Match> {
    val mockUser = getMockUsers().first()
    return listOf(
        Match(
            id = "1",
            user = mockUser,
            createdAt = "2024-01-15T10:00:00Z",
            lastMessage = com.vow.app.data.model.Message(
                id = "1",
                matchId = "1",
                senderId = "1",
                content = "Hey! I saw you like hiking too 😊",
                type = com.vow.app.data.model.MessageType.TEXT,
                mediaUrl = null,
                isRead = false,
                createdAt = "2024-01-15T10:30:00Z"
            ),
            unreadCount = 2
        )
    )
}

@Composable
fun ChatScreen(
    matchId: String
) {
    val messages = remember { mutableStateOf<List<com.vow.app.data.model.Message>>(getMockMessages()) }
    var newMessage by remember { mutableStateOf("") }

    Column(
        modifier = Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.Top
    ) {
        // Top bar
        Row(
            modifier = Modifier.fillMaxWidth().padding(16.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            androidx.compose.material3.IconButton(onClick = { /* navigate back */ }) {
                Icon(androidx.compose.material.icons.Icons.Default.ArrowBack, "Back", tint = VowColors.OnBackground, modifier = Modifier.size(24.dp))
            }
            AsyncImage(
                model = getMockUsers().first().getMainPhotoUrl() ?: "",
                contentDescription = "User",
                modifier = Modifier.size(40.dp).clip(VowShapes.circle),
                contentScale = androidx.compose.foundation.layout.ContentScale.Crop
            )
            androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(12.dp))
            Text("Sarah", fontSize = 18.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium, color = VowColors.OnBackground)
            androidx.compose.foundation.layout.Spacer(modifier = Modifier.weight(1f))
            androidx.compose.material3.IconButton(onClick = { /* call */ }) {
                Icon(androidx.compose.material.icons.Icons.Default.Call, "Call", tint = VowColors.OnSurface, modifier = Modifier.size(24.dp))
            }
            androidx.compose.material3.IconButton(onClick = { /* video call */ }) {
                Icon(androidx.compose.material.icons.Icons.Default.Videocam, "Video", tint = VowColors.OnSurface, modifier = Modifier.size(24.dp))
            }
        }

        // Messages
        androidx.compose.foundation.lazy.LazyColumn(
            modifier = Modifier.fillMaxSize().padding(bottom = 80.dp),
            reverseLayout = true,
            verticalArrangement = Arrangement.spacedBy(8.dp),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp)
        ) {
            items(messages.value) { message ->
                MessageBubble(
                    message = message,
                    isOwn = message.senderId == "current_user"
                )
            }
        }

        // Input
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp)
                .background(VowColors.Surface)
        ) {
            Row(
                modifier = Modifier.padding(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                androidx.compose.material3.IconButton(onClick = { /* attach */ }) {
                    Icon(androidx.compose.material.icons.Icons.Default.Add, "Attach", tint = VowColors.OnSurfaceVariant, modifier = Modifier.size(24.dp))
                }
                androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(4.dp))
                androidx.compose.material3.TextField(
                    value = newMessage,
                    onValueChange = { newMessage = it },
                    placeholder = { Text("Type a message...", color = VowColors.OnSurfaceMuted) },
                    modifier = Modifier.weight(1f).padding(horizontal = 8.dp),
                    singleLine = true,
                    colors = androidx.compose.material3.TextFieldDefaults.textFieldColors(
                        containerColor = VowColors.SurfaceVariant,
                        focusedContainerColor = VowColors.SurfaceVariant
                    )
                )
                androidx.compose.material3.IconButton(
                    onClick = { if (newMessage.isNotBlank()) { /* send message */ newMessage = "" } },
                    enabled = newMessage.isNotBlank()
                ) {
                    Icon(
                        imageVector = androidx.compose.material.icons.Icons.Default.Send,
                        contentDescription = "Send",
                        tint = if (newMessage.isNotBlank()) VowColors.Primary else VowColors.OnSurfaceMuted,
                        modifier = Modifier.size(24.dp)
                    )
                }
            }
        }
    }
}

@Composable
fun MessageBubble(
    message: com.vow.app.data.model.Message,
    isOwn: Boolean
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = if (isOwn) Arrangement.End else Arrangement.Start
    ) {
        Box(
            modifier = Modifier
                .padding(horizontal = 8.dp, vertical = 4.dp)
                .widthIn(max = 280.dp),
            contentAlignment = if (isOwn) Alignment.TopEnd else Alignment.TopStart
        ) {
            Card(
                colors = androidx.compose.material3.CardDefaults.cardColors(
                    containerColor = if (isOwn) VowColors.Primary else VowColors.SurfaceVariant
                ),
                shape = VowShapes.medium
            ) {
                Text(
                    text = message.content,
                    fontSize = 16.sp,
                    color = if (isOwn) VowColors.OnPrimary else VowColors.OnSurface,
                    modifier = Modifier.padding(12.dp)
                )
            }
            Text(
                text = formatTime(message.createdAt),
                fontSize = 10.sp,
                color = VowColors.OnSurfaceMuted,
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp)
            )
        }
    }
}

fun getMockUsers(): List<com.vow.app.data.model.User> {
    return listOf(
        com.vow.app.data.model.User(
            id = "1",
            email = "sarah@example.com",
            name = "Sarah",
            gender = com.vow.app.data.model.Gender.FEMALE,
            birthDate = "1995-05-15",
            lookingFor = com.vow.app.data.model.LookingFor.MEN,
            bio = "Love hiking, photography, and trying new restaurants.",
            photos = listOf(
                com.vow.app.data.model.Photo("1", "https://picsum.photos/seed/sarah1/400/600", null, true, false, "approved", 0)
            ),
            interests = listOf("Travel", "Photography", "Hiking", "Cooking"),
            values = listOf("Honesty", "Adventure", "Kindness"),
            familyGoals = com.vow.app.data.model.FamilyGoals.MARRIAGE,
            wantChildren = com.vow.app.data.model.WantChildren.MAYBE,
            relationshipType = com.vow.app.data.model.RelationshipType.SERIOUS,
            location = com.vow.app.data.model.Location(40.7128, -74.0060, "New York", "USA"),
            distanceKm = 5,
            isVerified = true,
            isPremium = true,
            isOnline = true,
            lastActive = null,
            matchPercentage = 92,
            createdAt = "2024-01-15T10:00:00Z",
            updatedAt = "2024-01-15T10:00:00Z"
        )
    )
}

fun getMockMessages(): List<com.vow.app.data.model.Message> {
    return listOf(
        com.vow.app.data.model.Message(
            id = "1",
            matchId = "1",
            senderId = "1",
            content = "Hey! I saw you like hiking too 😊",
            type = com.vow.app.data.model.MessageType.TEXT,
            mediaUrl = null,
            isRead = true,
            createdAt = "2024-01-15T10:30:00Z"
        ),
        com.vow.app.data.model.Message(
            id = "2",
            matchId = "1",
            senderId = "current_user",
            content = "Yeah! I love the trails near Central Park. Have you been?",
            type = com.vow.app.data.model.MessageType.TEXT,
            mediaUrl = null,
            isRead = true,
            createdAt = "2024-01-15T10:32:00Z"
        ),
        com.vow.app.data.model.Message(
            id = "3",
            matchId = "1",
            senderId = "1",
            content = "Not yet! I usually go to the Catskills on weekends. We should go together sometime!",
            type = com.vow.app.data.model.MessageType.TEXT,
            mediaUrl = null,
            isRead = false,
            createdAt = "2024-01-15T10:35:00Z"
        )
    )
}